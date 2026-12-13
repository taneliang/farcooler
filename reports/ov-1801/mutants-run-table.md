# Test proof: ov-1801-client-in-process

Base `eae12f350`, head `b0a4e2824`. `cargo test` arguments: `(none: every test of the package)`. 10 mutant shards per side. Run: https://github.com/taneliang/farcooler/actions/runs/49160600357

**INCOMPLETE.** These parts have no result, so the table below is not the proof:

- coverage head farcooler-client: cargo llvm-cov exited 101

## Mutants

Killed is caught plus timed out, of caught + missed + timed out. cargo-mutants: `--in-place --shard k/n`, the same files and arguments on both sides.

| File | Base killed / viable | Base missed, timeout, unviable | Head killed / viable | Head missed, timeout, unviable | Holds |
|---|---|---|---|---|---|
| `crates/client/src/session.rs` | 113/188 (60.1%) | 75, 5, 11 | 114/188 (60.6%) | 74, 3, 11 | **no** |
| `crates/client/src/session/files.rs` | 8/8 (100.0%) | 0, 0, 0 | 8/8 (100.0%) | 0, 0, 0 | yes |
| `crates/client/src/session/board_reads.rs` | 3/3 (100.0%) | 0, 0, 0 | 3/3 (100.0%) | 0, 0, 0 | yes |

Missed on head, caught on base, in `crates/client/src/session.rs`:

- `crates/client/src/session.rs:1645: replace now_millis -> i64 with 0`
- `crates/client/src/session.rs:1645: replace now_millis -> i64 with 1`
- `crates/client/src/session.rs:1645: replace now_millis -> i64 with -1`

## Coverage

Covered lines per file, `cargo llvm-cov` over the same packages and arguments. Lost: a covered line of base that is unchanged on head and not covered there.

| File | Base covered | Head covered | Unchanged lines lost |
|---|---|---|---|
| `crates/client/src/account_view.rs` | 247 | absent | 247 (lines 17, 18, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, … on head) |
| `crates/client/src/actions.rs` | 184 | absent | 184 (lines 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, … on head) |
| `crates/client/src/answer_refusal.rs` | 38 | absent | 38 (lines 29, 30, 31, 32, 33, 34, 38, 40, 42, 43, 45, 47, … on head) |
| `crates/client/src/changes_json.rs` | 46 | absent | 46 (lines 172, 173, 174, 178, 185, 186, 187, 188, 189, 190, 191, 192, … on head) |
| `crates/client/src/conversation_words.rs` | 149 | absent | 149 (lines 33, 34, 35, 37, 38, 39, 71, 72, 73, 74, 75, 76, … on head) |
| `crates/client/src/deadlines.rs` | 62 | absent | 62 (lines 65, 66, 67, 75, 76, 77, 78, 117, 118, 119, 120, 121, … on head) |
| `crates/client/src/device_keys.rs` | 103 | absent | 103 (lines 62, 63, 64, 65, 66, 69, 86, 87, 88, 89, 91, 95, … on head) |
| `crates/client/src/engine_page.rs` | 57 | absent | 57 (lines 103, 104, 197, 198, 199, 200, 201, 204, 205, 206, 207, 208, … on head) |
| `crates/client/src/engine_view.rs` | 363 | absent | 363 (lines 201, 202, 204, 205, 207, 208, 209, 210, 211, 212, 213, 217, … on head) |
| `crates/client/src/enroll_view.rs` | 143 | absent | 143 (lines 76, 77, 78, 80, 81, 93, 97, 99, 100, 109, 110, 119, … on head) |
| `crates/client/src/event_json.rs` | 70 | absent | 70 (lines 21, 23, 24, 25, 27, 28, 30, 32, 36, 37, 38, 51, … on head) |
| `crates/client/src/ffi.rs` | 1063 | absent | 1063 (lines 152, 153, 154, 155, 156, 159, 160, 161, 162, 163, 164, 165, … on head) |
| `crates/client/src/ffi/../../../../test/daemon_binary.rs` | 30 | absent | deleted |
| `crates/client/src/ffi/answers_args.rs` | 14 | absent | 14 (lines 14, 15, 16, 17, 18, 20, 28, 29, 30, 31, 32, 33, … on head) |
| `crates/client/src/ffi/approval_args.rs` | 12 | absent | 12 (lines 12, 13, 14, 21, 22, 24, 25, 29, 32, 33, 36, 38 on head) |
| `crates/client/src/ffi/board_reads_args.rs` | 55 | absent | 55 (lines 13, 15, 16, 17, 18, 19, 20, 21, 22, 24, 25, 26, … on head) |
| `crates/client/src/ffi/calls.rs` | 67 | absent | 67 (lines 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 53, … on head) |
| `crates/client/src/ffi/claude_sign_in_args.rs` | 16 | absent | 16 (lines 12, 13, 14, 16, 17, 18, 20, 21, 22, 23, 25, 34, … on head) |
| `crates/client/src/ffi/device_keys.rs` | 43 | absent | 43 (lines 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, … on head) |
| `crates/client/src/ffi/files_args.rs` | 42 | absent | 42 (lines 14, 15, 16, 17, 19, 21, 22, 24, 25, 26, 29, 30, … on head) |
| `crates/client/src/ffi/images_arg.rs` | 20 | absent | 20 (lines 9, 10, 11, 12, 13, 14, 15, 16, 17, 19, 23, 24, … on head) |
| `crates/client/src/ffi/reach.rs` | 45 | absent | 45 (lines 19, 20, 21, 24, 25, 26, 27, 28, 29, 39, 42, 43, … on head) |
| `crates/client/src/ffi/rep_args.rs` | 30 | absent | 30 (lines 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, … on head) |
| `crates/client/src/ffi/revoke_args.rs` | 9 | absent | 9 (lines 8, 9, 10, 18, 19, 20, 21, 22, 23 on head) |
| `crates/client/src/ffi/route.rs` | 41 | absent | 41 (lines 18, 19, 20, 22, 100, 105, 106, 107, 108, 109, 110, 112, … on head) |
| `crates/client/src/ffi/rows_args.rs` | 35 | absent | 35 (lines 26, 27, 28, 29, 30, 31, 32, 33, 38, 39, 40, 41, … on head) |
| `crates/client/src/ffi/sealed_reply.rs` | 21 | absent | 21 (lines 38, 39, 40, 41, 42, 43, 44, 45, 47, 50, 53, 54, … on head) |
| `crates/client/src/ffi/step_up_args.rs` | 27 | absent | 27 (lines 10, 11, 12, 14, 15, 16, 21, 22, 23, 24, 28, 30, … on head) |
| `crates/client/src/ffi/subscribe.rs` | 14 | absent | 14 (lines 17, 21, 22, 23, 24, 26, 28, 33, 34, 39, 40, 41, … on head) |
| `crates/client/src/ffi/teammate.rs` | 47 | absent | 47 (lines 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 57, 60, … on head) |
| `crates/client/src/ffi/teammate_enroll_args.rs` | 17 | absent | 17 (lines 20, 22, 23, 24, 25, 26, 27, 28, 29, 30, 32, 33, … on head) |
| `crates/client/src/ffi/theme_json.rs` | 0 | absent | 0 |
| `crates/client/src/files_json.rs` | 57 | absent | 57 (lines 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 25, … on head) |
| `crates/client/src/glacier_board.rs` | 150 | absent | 150 (lines 47, 48, 49, 50, 51, 53, 54, 55, 58, 61, 62, 63, … on head) |
| `crates/client/src/glacier_shell.rs` | 400 | absent | 400 (lines 67, 68, 69, 70, 71, 73, 74, 78, 79, 80, 81, 82, … on head) |
| `crates/client/src/glacier_thread.rs` | 152 | absent | 152 (lines 54, 55, 56, 61, 62, 63, 64, 65, 66, 67, 68, 70, … on head) |
| `crates/client/src/members_json.rs` | 124 | absent | 124 (lines 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 44, … on head) |
| `crates/client/src/needs_you_json.rs` | 366 | absent | 366 (lines 24, 25, 26, 33, 34, 35, 36, 37, 40, 42, 44, 45, … on head) |
| `crates/client/src/needs_you_view.rs` | 138 | absent | 138 (lines 57, 58, 59, 61, 62, 63, 64, 65, 66, 67, 68, 69, … on head) |
| `crates/client/src/plan_json.rs` | 426 | absent | 426 (lines 19, 20, 21, 23, 25, 26, 27, 28, 29, 30, 31, 32, … on head) |
| `crates/client/src/plan_pages.rs` | 40 | absent | 40 (lines 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 38, 39, … on head) |
| `crates/client/src/plan_view.rs` | 61 | absent | 61 (lines 480, 485, 486, 487, 488, 490, 491, 495, 496, 497, 501, 502, … on head) |
| `crates/client/src/plan_view/build.rs` | 548 | absent | 548 (lines 44, 45, 46, 49, 50, 51, 54, 55, 56, 58, 59, 60, … on head) |
| `crates/client/src/plan_view/build/ticket_detail.rs` | 77 | absent | 77 (lines 79, 80, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, … on head) |
| `crates/client/src/plan_view/column.rs` | 257 | absent | 257 (lines 96, 97, 98, 99, 100, 101, 103, 119, 120, 121, 124, 125, … on head) |
| `crates/client/src/plan_view/ffi.rs` | 4 | absent | 4 (lines 10, 11, 12, 13 on head) |
| `crates/client/src/plan_view/input.rs` | 24 | absent | 24 (lines 41, 42, 43, 44, 45, 46, 47, 71, 72, 73, 105, 106, … on head) |
| `crates/client/src/plan_view/landing_queue.rs` | 98 | absent | 98 (lines 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 24, 25, … on head) |
| `crates/client/src/plan_view/words.rs` | 90 | absent | 90 (lines 28, 29, 30, 31, 33, 37, 38, 39, 40, 42, 46, 47, … on head) |
| `crates/client/src/recovery_view.rs` | 34 | absent | 34 (lines 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17, … on head) |
| `crates/client/src/rows_json.rs` | 29 | absent | 29 (lines 11, 12, 13, 14, 15, 18, 19, 20, 21, 22, 23, 25, … on head) |
| `crates/client/src/runner_update_view.rs` | 0 | absent | 0 |
| `crates/client/src/session.rs` | 637 | absent | 637 (lines 125, 126, 127, 128, 129, 130, 131, 132, 133, 134, 137, 148, … on head) |
| `crates/client/src/session/approval.rs` | 59 | absent | 59 (lines 27, 28, 29, 31, 32, 33, 44, 46, 47, 50, 51, 52, … on head) |
| `crates/client/src/session/board_order.rs` | 32 | absent | 32 (lines 4, 5, 6, 10, 11, 13, 14, 15, 16, 18, 23, 25, … on head) |
| `crates/client/src/session/board_reads.rs` | 69 | absent | 60 (lines 31, 32, 33, 34, 35, 36, 37, 40, 43, 45, 46, 47, … on head) |
| `crates/client/src/session/bring_draft.rs` | 9 | absent | 9 (lines 17, 18, 19, 20, 21, 22, 24, 25, 28 on head) |
| `crates/client/src/session/changes.rs` | 46 | absent | 46 (lines 22, 23, 24, 25, 26, 28, 29, 30, 31, 32, 33, 34, … on head) |
| `crates/client/src/session/crash_report.rs` | 46 | absent | 46 (lines 50, 51, 52, 54, 55, 56, 57, 58, 59, 60, 61, 62, … on head) |
| `crates/client/src/session/draft_prompt.rs` | 90 | absent | 90 (lines 79, 80, 81, 82, 83, 84, 85, 87, 88, 89, 90, 91, … on head) |
| `crates/client/src/session/engine.rs` | 0 | absent | 0 |
| `crates/client/src/session/enroll_wire.rs` | 32 | absent | 32 (lines 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, … on head) |
| `crates/client/src/session/files.rs` | 49 | absent | 41 (lines 23, 24, 25, 26, 28, 33, 34, 35, 36, 38, 42, 43, … on head) |
| `crates/client/src/session/glacier_board.rs` | 47 | absent | 47 (lines 26, 27, 35, 37, 39, 40, 41, 49, 50, 51, 52, 53, … on head) |
| `crates/client/src/session/interrupt.rs` | 0 | absent | 0 |
| `crates/client/src/session/link.rs` | 87 | absent | 87 (lines 58, 59, 60, 61, 62, 63, 64, 68, 69, 70, 80, 81, … on head) |
| `crates/client/src/session/members.rs` | 35 | absent | 35 (lines 10, 11, 12, 13, 14, 17, 23, 24, 25, 26, 27, 28, … on head) |
| `crates/client/src/session/notice_task.rs` | 23 | absent | 23 (lines 10, 11, 12, 13, 14, 15, 16, 24, 25, 26, 27, 28, … on head) |
| `crates/client/src/session/plan.rs` | 60 | absent | 60 (lines 10, 11, 12, 14, 15, 17, 18, 24, 70, 71, 72, 73, … on head) |
| `crates/client/src/session/pr_actions.rs` | 50 | absent | 50 (lines 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, … on head) |
| `crates/client/src/session/rekey.rs` | 0 | absent | 0 |
| `crates/client/src/session/results.rs` | 8 | absent | 8 (lines 5, 6, 7, 9, 10, 18, 75, 98 on head) |
| `crates/client/src/session/rows.rs` | 48 | absent | 48 (lines 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, … on head) |
| `crates/client/src/session/step_up.rs` | 124 | absent | 124 (lines 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 55, 56, … on head) |
| `crates/client/src/session/teammate.rs` | 97 | absent | 97 (lines 72, 73, 74, 75, 79, 83, 90, 91, 92, 96, 98, 99, … on head) |
| `crates/client/src/session/terminal_ids.rs` | 11 | absent | 11 (lines 11, 12, 14, 15, 16, 25, 26, 27, 32, 33, 34 on head) |
| `crates/client/src/session/terminal_json.rs` | 74 | absent | 74 (lines 7, 8, 9, 10, 11, 12, 16, 17, 18, 19, 20, 23, … on head) |
| `crates/client/src/session/terminal_writer.rs` | 13 | absent | 13 (lines 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, … on head) |
| `crates/client/src/session/web_board.rs` | 46 | absent | 46 (lines 10, 11, 12, 13, 14, 18, 19, 20, 21, 22, 24, 28, … on head) |
| `crates/client/src/session/web_review.rs` | 113 | absent | 113 (lines 16, 17, 18, 19, 20, 21, 23, 24, 25, 26, 28, 29, … on head) |
| `crates/client/src/session/work.rs` | 0 | absent | 0 |
| `crates/client/src/session/workflow.rs` | 130 | absent | 130 (lines 41, 44, 45, 46, 47, 48, 49, 51, 53, 54, 55, 56, … on head) |
| `crates/client/src/ssh.rs` | 206 | absent | 206 (lines 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 90, 125, … on head) |
| `crates/client/src/task_board_view.rs` | 592 | absent | 592 (lines 49, 50, 51, 52, 53, 54, 55, 56, 57, 60, 61, 62, … on head) |
| `crates/client/src/task_starts_json.rs` | 123 | absent | 123 (lines 15, 16, 17, 18, 19, 20, 21, 23, 25, 26, 28, 29, … on head) |
| `crates/client/src/tasks_json.rs` | 153 | absent | 153 (lines 28, 29, 30, 31, 32, 33, 34, 37, 39, 42, 43, 45, … on head) |
| `crates/client/src/terminal_input.rs` | 39 | absent | 39 (lines 20, 21, 22, 24, 28, 29, 39, 40, 41, 42, 44, 45, … on head) |
| `crates/client/src/ticket_keys.rs` | 64 | absent | 64 (lines 25, 26, 27, 35, 36, 37, 38, 40, 41, 42, 43, 44, … on head) |
| `crates/client/src/usage_json.rs` | 145 | absent | 145 (lines 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, … on head) |
| `crates/client/src/web_board.rs` | 118 | absent | 118 (lines 15, 16, 17, 19, 20, 21, 22, 24, 25, 26, 27, 28, … on head) |
| `crates/client/src/web_review.rs` | 361 | absent | 361 (lines 20, 21, 22, 23, 25, 90, 91, 92, 93, 94, 95, 96, … on head) |
| `crates/client/src/work_view.rs` | 194 | absent | 194 (lines 125, 126, 127, 129, 130, 131, 132, 134, 135, 136, 137, 138, … on head) |
| `crates/client/src/workday.rs` | 103 | absent | 103 (lines 68, 69, 70, 71, 73, 74, 75, 76, 78, 80, 81, 82, … on head) |
| `crates/client/src/workflow_presentation.rs` | 164 | absent | 164 (lines 16, 17, 18, 99, 100, 101, 102, 104, 107, 108, 192, 193, … on head) |
| `crates/client/src/workflow_presentation/display.rs` | 79 | absent | 79 (lines 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 16, … on head) |
| `crates/client/src/workflow_presentation/page.rs` | 52 | absent | 52 (lines 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, … on head) |
| `crates/client/src/workflow_presentation/style.rs` | 46 | absent | 46 (lines 18, 19, 20, 21, 23, 32, 33, 34, 35, 36, 37, 38, … on head) |
| `crates/client/src/workspace_layout.rs` | 382 | absent | 382 (lines 41, 42, 43, 95, 96, 97, 98, 99, 100, 101, 103, 104, … on head) |
| `crates/client/src/workspaces_json.rs` | 124 | absent | 124 (lines 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, … on head) |

0 other files have the same covered-line count and lose no line.

Lost in `crates/client/src/account_view.rs`:

- head line 17 (base 17): `pub fn view(overview: &Value, here: Option<&str>, now: i64) -> Value {`
- head line 18 (base 18): `let list = |key: &str| overview.get(key).and_then(Value::as_array).cloned().unwrap_or_default();`
- head line 22 (base 22): `let raw = list("devices");`
- head line 23 (base 23): `let web_left = raw.iter().any(|d| d.get("kind").and_then(Value::as_str) == Some("browser"));`
- head line 24 (base 24): `let last = raw.len() == 1;`
- head line 25 (base 25): `let devices: Vec<Value> = raw.iter().map(|d| device(d, here, now, web_left, last)).collect();`
- head line 26 (base 26): `let installs: Vec<Value> = list("installs").iter().map(|i| install(i, now)).collect();`
- head line 27 (base 27): `let runners: Vec<Value> = list("runners").iter().map(|r| runner(r, now)).collect();`
- head line 28 (base 28): `let email = overview.get("email").and_then(Value::as_str).filter(|e| !e.is_empty());`
- head line 29 (base 29): `json!({`
- head line 30 (base 30): `"title": "Account",`
- head line 31 (base 31): `"close": "Close",`
- head line 32 (base 32): `"loading": "Loading your devices and runners…",`
- head line 33 (base 33): `"loadFailed": "Far Cooler couldn’t load your devices and runners. Check your connection, then close `
- head line 34 (base 34): `"signedInAs": email.map(|e| format!("Signed in as {e}")).unwrap_or_default(),`
- head line 35 (base 35): `"remove": "Remove",`
- head line 36 (base 36): `"cancel": "Cancel",`
- head line 37 (base 37): `"asking": "Touch your passkey and verify it’s you to remove it.",`
- head line 38 (base 38): `"sections": [`
- head line 39 (base 39): `section("Devices", "Browsers and apps that can open your runners.", "No devices yet.", devices),`
- head line 40 (base 40): `section("Notifications", "App installs that get this account’s notifications. Removing one stops the`
- head line 41 (base 41): `section("Runners", "The computers your agents work on.", "No runners yet.", runners),`
- head line 43 (base 43): `"everywhere": {`
- head line 44 (base 44): `"title": "Sessions",`
- head line 45 (base 45): `"detail": "Ending every session signs your account out on every browser and app, this one included, `
- head line 46 (base 46): `"button": "End Every Session",`
- head line 47 (base 47): `"asking": "Touch your passkey and verify it’s you to end every session.",`
- head line 48 (base 48): `"done": "Every session on your account has ended.",`
- head line 49 (base 49): `"doneIncomplete": "Every session on your account has ended here. A few may take some minutes to end `
- head line 51 (base 51): `"refusals": REFUSALS.iter().map(|w| (w.to_string(), Value::from(refusal(w)))).collect::<serde_json::`
- head line 52 (base 52): `"invitations": invitations(),`
- head line 54 (base 54): `}`
- head line 60 (base 60): `fn invitations() -> Value {`
- head line 61 (base 61): `json!({`
- head line 62 (base 62): `"open": "Invite",`
- head line 63 (base 63): `"lead": "An invitation shows a teammate how to get on this runner. It doesn’t let them in by itself:`
- head line 64 (base 64): `"loading": "Loading invitations…",`
- head line 65 (base 65): `"loadFailed": "Far Cooler couldn’t load the invitations. Check your connection, then try again.",`
- head line 66 (base 66): `"none": "No one is invited yet.",`
- head line 67 (base 67): `"nobody": "Everyone else in this team owns this runner or is invited already.",`

Lost in `crates/client/src/actions.rs`:

- head line 46 (base 46): `async fn call<R, W>(`
- head line 47 (base 47): `client: &Client<R, W>,`
- head line 48 (base 48): `method: &str,`
- head line 49 (base 49): `target: Uuid,`
- head line 50 (base 50): `payload: Option<request::Payload>,`
- head line 51 (base 51): `) -> Result<Option<result::Value>, ClientError>`
- head line 52 (base 52): `where`
- head line 53 (base 53): `R: AsyncRead + Unpin + Send,`
- head line 54 (base 54): `W: AsyncWrite + Unpin + Send,`
- head line 55 (base 55): `{`
- head line 56 (base 56): `call_requiring(client, method, target, payload, Vec::new()).await`
- head line 57 (base 57): `}`
- head line 61 (base 61): `async fn call_requiring<R, W>(`
- head line 62 (base 62): `client: &Client<R, W>,`
- head line 63 (base 63): `method: &str,`
- head line 64 (base 64): `target: Uuid,`
- head line 65 (base 65): `payload: Option<request::Payload>,`
- head line 66 (base 66): `required: Vec<String>,`
- head line 67 (base 67): `) -> Result<Option<result::Value>, ClientError>`
- head line 68 (base 68): `where`
- head line 69 (base 69): `R: AsyncRead + Unpin + Send,`
- head line 70 (base 70): `W: AsyncWrite + Unpin + Send,`
- head line 71 (base 71): `{`
- head line 72 (base 72): `let mut request = farcooler_transport::request(method);`
- head line 73 (base 73): `request.required_capabilities = required;`
- head line 74 (base 74): `request.target_resource_id = Some(bytes::Bytes::copy_from_slice(target.as_bytes()));`
- head line 75 (base 75): `if let Some(p) = payload {`
- head line 76 (base 76): `request.payload = Some(p);`
- head line 77 (base 77): `}`
- head line 78 (base 78): `Ok(client.call_with(request, CallOptions::default()).await?.value)`
- head line 79 (base 79): `}`
- head line 81 (base 81): `pub async fn hide_worktree<R, W>(`
- head line 82 (base 82): `client: &Client<R, W>,`
- head line 83 (base 83): `worktree: Uuid,`
- head line 84 (base 84): `) -> Result<(), ClientError>`
- head line 85 (base 85): `where`
- head line 86 (base 86): `R: AsyncRead + Unpin + Send,`
- head line 87 (base 87): `W: AsyncWrite + Unpin + Send,`
- head line 88 (base 88): `{`
- head line 89 (base 89): `call(client, "worktree.hide", worktree, None).await.map(|_| ())`

Lost in `crates/client/src/answer_refusal.rs`:

- head line 29 (base 29): `pub fn sentence(failure: &Failure) -> String {`
- head line 30 (base 30): `let runner = Some(failure.runner.as_str()).filter(|r| !r.is_empty()).unwrap_or("the runner");`
- head line 31 (base 31): `let agent = Some(failure.agent.as_str()).filter(|a| !a.is_empty()).unwrap_or("the agent");`
- head line 32 (base 32): `match failure.what.as_deref() {`
- head line 33 (base 33): `Some("not_held") => return farcooler_core::error::sentence("not_held").unwrap_or_default().to_string`
- head line 34 (base 34): `Some("not_delivered") => return format!("Couldn’t reach {agent}. Try again."),`
- head line 38 (base 38): `_ => {}`
- head line 40 (base 40): `if failure.word != "refused" {`
- head line 42 (base 42): `return if matches!(failure.word.as_str(), "closed" | "no_answer") {`
- head line 43 (base 43): `format!("{runner} didn’t answer. Your answer may not have arrived. Check the terminal, then try agai`
- head line 45 (base 45): `"Your answer may not have reached the runner. Try again.".into()`
- head line 47 (base 47): `}`
- head line 48 (base 48): `match failure.code.as_deref() {`
- head line 50 (base 50): `Some("capability-unsupported") => format!("Far Cooler on {runner} is too old for this. Update it the`
- head line 52 (base 52): `_ => format!("{runner} didn’t take your answer. Try again."),`
- head line 54 (base 54): `}`
- head line 57 (base 57): `pub fn json(request: &str) -> Option<String> {`
- head line 63 (base 63): `let asked: Request = serde_json::from_str(request).ok()?;`
- head line 64 (base 64): `Some(match asked.schema {`
- head line 65 (base 65): `1 => json!({ "schema": 1, "answer_refusal": sentence(&asked.answer_refusal) }),`
- head line 68 (base 68): `}`
- head line 75 (base 75): `fn says_why_by_what_then_code_then_the_connections_word() {`
- head line 76 (base 76): `let say = |word: &str, code: Option<&str>, what: Option<&str>| {`
- head line 77 (base 77): `sentence(&Failure { word: word.into(), code: code.map(Into::into), what: what.map(Into::into), runne`
- head line 78 (base 78): `};`
- head line 79 (base 79): `assert_eq!(say("refused", Some("resource-conflict"), Some("not_held")), "Someone already answered th`
- head line 80 (base 80): `assert_eq!(say("refused", None, Some("not_delivered")), "Couldn’t reach claude. Try again.");`
- head line 81 (base 81): `assert_eq!(say("refused", Some("capability-unsupported"), None), "Far Cooler on studio is too old fo`
- head line 82 (base 82): `assert_eq!(say("refused", Some("something-new"), None), "studio didn’t take your answer. Try again."`
- head line 83 (base 83): `assert!(say("closed", None, None).starts_with("studio didn’t answer."));`
- head line 84 (base 84): `assert_eq!(say("unsupported", None, None), "Your answer may not have reached the runner. Try again."`
- head line 85 (base 85): `}`
- head line 88 (base 88): `fn answers_only_its_own_request_and_needs_no_names() {`
- head line 89 (base 89): `assert_eq!(json(r#"{"schema":1,"needs_you":[]}"#), None);`
- head line 90 (base 90): `assert_eq!(`
- head line 91 (base 91): `json(r#"{"schema":1,"answer_refusal":{"word":"refused","what":"not_delivered"}}"#).unwrap(),`
- head line 92 (base 92): `r#"{"answer_refusal":"Couldn’t reach the agent. Try again.","schema":1}"#`
- head line 94 (base 94): `}`

Lost in `crates/client/src/changes_json.rs`:

- head line 172 (base 172): `pub fn file_diff_json(d: &pb::FileDiff) -> serde_json::Value {`
- head line 173 (base 173): `json!({`
- head line 174 (base 174): `"path": d.path,`
- head line 178 (base 178): `"unsupported": d.unsupported.and_then(|u| match pb::DiffUnsupported::try_from(u) {`
- head line 185 (base 185): `"truncated": d.truncated.is_some(),`
- head line 186 (base 186): `"firstParentOfMerge": d.first_parent_of_merge,`
- head line 187 (base 187): `"hunks": d.hunks.iter().map(|h| json!({`
- head line 188 (base 188): `"index": h.index,`
- head line 189 (base 189): `"header": h.header,`
- head line 190 (base 190): `"oldStart": h.old_start,`
- head line 191 (base 191): `"newStart": h.new_start,`
- head line 192 (base 192): `"lines": h.lines.iter().map(|l| json!({`
- head line 193 (base 193): `"kind": match pb::DiffLineKind::try_from(l.kind) {`
- head line 194 (base 194): `Ok(pb::DiffLineKind::Added) => "added",`
- head line 195 (base 195): `Ok(pb::DiffLineKind::Removed) => "removed",`
- head line 196 (base 196): `_ => "context",`
- head line 198 (base 198): `"oldNumber": l.old_no,`
- head line 199 (base 199): `"newNumber": l.new_no,`
- head line 200 (base 200): `"text": l.text,`
- head line 201 (base 201): `"noNewline": l.no_newline,`
- head line 205 (base 205): `}`
- head line 240 (base 240): `pub fn stack_json(l: &farcooler_protocol::v1::StackLinkList) -> serde_json::Value {`
- head line 242 (base 242): `json!({`
- head line 246 (base 246): `"cycleDetected": l.cycle_detected,`
- head line 255 (base 255): `"prKnown": l.pr_known,`
- head line 260 (base 260): `"repoUrl": if l.repo_url.is_empty() { serde_json::Value::Null } else { json!(l.repo_url) },`
- head line 261 (base 261): `"links": l.items.iter().map(|k| json!({`
- head line 262 (base 262): `"branch": k.branch,`
- head line 263 (base 263): `"parentBranch": k.parent_branch,`
- head line 266 (base 266): `"parentGuessed": ParentSource::try_from(k.parent_source) == Ok(ParentSource::Guessed),`
- head line 267 (base 267): `"ahead": k.ahead,`
- head line 268 (base 268): `"behind": k.behind,`
- head line 269 (base 269): `"pr": k.pr.as_ref().map(|p| json!({`
- head line 270 (base 270): `"number": p.number,`
- head line 271 (base 271): `"url": p.url,`
- head line 272 (base 272): `"state": match PrState::try_from(p.state) {`
- head line 273 (base 273): `Ok(PrState::Open) => "open",`
- head line 279 (base 279): `"checks": match CheckState::try_from(p.checks) {`
- head line 280 (base 280): `Ok(CheckState::Passing) => "passing",`
- head line 285 (base 285): `"review": match ReviewDecision::try_from(p.review_decision) {`

Lost in `crates/client/src/conversation_words.rs`:

- head line 33 (base 33): `fn said(text: impl Into<String>) -> Issue {`
- head line 34 (base 34): `Issue { kind: "said", text: Some(text.into()) }`
- head line 35 (base 35): `}`
- head line 37 (base 37): `fn row(kind: &'static str) -> Issue {`
- head line 38 (base 38): `Issue { kind, text: None }`
- head line 39 (base 39): `}`
- head line 71 (base 71): `pub fn words(style: Style, agent: &str) -> Words {`
- head line 72 (base 72): `let send_now = style.label("send now");`
- head line 73 (base 73): `let send = BTreeMap::from([`
- head line 74 (base 74): `("prompt", row("handoff")),`
- head line 75 (base 75): `("dialog", row("handoff")),`
- head line 76 (base 76): `("handoff", row("panel")),`
- head line 77 (base 77): `("draft", row("draft")),`
- head line 78 (base 78): `("typing", said("Someone typed in the terminal in the last 3 seconds, so the message wasn’t sent. Tr`
- head line 79 (base 79): `("busy", said(format!("{agent} takes messages only between turns, so this one wasn’t sent. Send it a`
- head line 80 (base 80): `("too_long", said(format!("That message is over {LONGEST} characters. Shorten it, or paste it in the`
- head line 81 (base 81): `("command", said(format!("{agent} would run that as a shell command or doesn’t have that command, so`
- head line 82 (base 82): `("paste_left", said("The message didn’t land in the box as typed, so it was left there and not sent.`
- head line 83 (base 83): `("left_at_shell", said(format!("{agent} quit as the message was typed. It wasn’t run."))),`
- head line 84 (base 84): `("unconfirmed", said(format!("{agent} didn’t confirm it took the message. Check the terminal before `
- head line 85 (base 85): `("not_running", said(format!("{agent} isn’t running in this pane."))),`
- head line 86 (base 86): `("not_an_agent", said(format!("{agent} isn’t running in this pane."))),`
- head line 87 (base 87): `("process_unreadable", said("The runner couldn’t read the agent pane’s processes, so the message was`
- head line 88 (base 88): `("unfamiliar", said("Far Cooler can’t read this terminal’s box, so nothing was typed.")),`
- head line 89 (base 89): `("unproven", said("Far Cooler can’t read this terminal’s box, so nothing was typed.")),`
- head line 90 (base 90): `("unconfirmable", said(format!("Far Cooler can’t find {agent}’s session to confirm a send, so nothin`
- head line 91 (base 91): `("unsupported", said(format!("{agent} can’t take a message from here. Use the terminal."))),`
- head line 92 (base 92): `("picker", said(format!("{agent} would open a picker for a last word that starts with @ or $, so the`
- head line 93 (base 93): `("too_tall", said(format!("That message is too tall for {agent}’s box to show whole, so it wasn’t se`
- head line 94 (base 94): `("images_too_large", said("These images are too large to send together. Send fewer or smaller ones."`
- head line 95 (base 95): `("images", said(format!("A message takes at most {MOST_IMAGES} images."))),`
- head line 96 (base 96): `("images:command", said("A slash command can’t carry images. Send it without them.")),`
- head line 97 (base 97): `("image_too_large", said("That image is too large to send. Use a smaller one.")),`
- head line 98 (base 98): `("backslash", said("Claude reads a backslash at the end as a new line, so the message wasn’t sent. R`
- head line 99 (base 99): `("image", said("One of the images couldn’t be read, so nothing was sent.")),`
- head line 100 (base 100): `("files", said(format!("A message takes at most {MOST_IMAGES} files."))),`
- head line 101 (base 101): `("files:command", said("A slash command can’t carry files. Send it without them.")),`
- head line 102 (base 102): `("file", said("One of the files didn’t reach the runner, so nothing was sent.")),`
- head line 103 (base 103): `("file_too_large", said("That file is too large to send. Files up to 16 MB work.")),`
- head line 104 (base 104): `("files_too_large", said("These files are too large to send together. Send fewer or smaller ones."))`

Lost in `crates/client/src/deadlines.rs`:

- head line 65 (base 65): `pub fn for_probe() -> CallOptions {`
- head line 66 (base 66): `CallOptions { deadline: Some(PROBE), urgent: true }`
- head line 67 (base 67): `}`
- head line 75 (base 75): `pub fn ends_the_link(method: &str, error: &crate::session::SessionError) -> bool {`
- head line 76 (base 76): `error.is_disconnect()`
- head line 77 (base 77): `|| (method == PROBE_METHOD && matches!(error, crate::session::SessionError::TimedOut { .. }))`
- head line 78 (base 78): `}`
- head line 117 (base 117): `pub fn for_method(method: &str) -> CallOptions {`
- head line 118 (base 118): `if INPUT_METHODS.contains(&method) {`
- head line 119 (base 119): `return CallOptions { deadline: Some(INPUT), urgent: true };`
- head line 120 (base 120): `}`
- head line 121 (base 121): `let work = WORK_METHODS`
- head line 122 (base 122): `.iter()`
- head line 123 (base 123): `.any(|m| if m.ends_with('.') || m.ends_with('_') { method.starts_with(m) } else { method == *m });`
- head line 124 (base 124): `CallOptions { deadline: Some(if work { WORK } else { ORDINARY }), urgent: false }`
- head line 125 (base 125): `}`
- head line 132 (base 132): `fn a_missed_deadline_is_its_own_failure_and_not_a_dropped_link() {`
- head line 134 (base 134): `let late: SessionError = farcooler_transport::ClientError::TimedOut {`
- head line 135 (base 135): `method: "changes.file_diff".into(),`
- head line 136 (base 136): `after: WORK,`
- head line 137 (base 137): `}`
- head line 138 (base 138): `.into();`
- head line 139 (base 139): `assert!(matches!(late, SessionError::TimedOut { .. }), "{late:?}");`
- head line 140 (base 140): `assert_eq!(late.word(), "timed_out");`
- head line 143 (base 143): `assert_eq!(late.to_string(), "The runner took too long to answer. Try again.");`
- head line 144 (base 144): `assert!(!late.is_disconnect(), "a slow answer must not empty the session slot");`
- head line 145 (base 145): `}`
- head line 150 (base 150): `fn a_silent_probe_ends_the_link_and_a_silent_read_does_not() {`
- head line 152 (base 152): `let silent = |method: &str| SessionError::TimedOut { method: method.into(), after: PROBE };`
- head line 153 (base 153): `assert!(ends_the_link(PROBE_METHOD, &silent("daemon.version")));`
- head line 154 (base 154): `assert!(!ends_the_link("fleet", &silent("terminal.list")));`
- head line 155 (base 155): `let refused = SessionError::Refused { code: 1, retryable: false, message: String::new(), what: Strin`
- head line 156 (base 156): `assert!(!ends_the_link(PROBE_METHOD, &refused), "a runner saying no is a runner answering");`
- head line 157 (base 157): `assert!(ends_the_link("fleet", &SessionError::Disconnected("gone".into())));`
- head line 158 (base 158): `}`
- head line 161 (base 161): `fn probe_tier_deadline() {`
- head line 162 (base 162): `let how = for_probe();`
- head line 163 (base 163): `assert_eq!(how.deadline, Some(PROBE));`
- head line 164 (base 164): `assert!(how.urgent, "a probe queued behind a diff would time out on the diff's account");`
- head line 165 (base 165): `assert!(PROBE < INPUT && PROBE >= Duration::from_secs(2), "{PROBE:?}");`

Lost in `crates/client/src/device_keys.rs`:

- head line 62 (base 62): `pub fn word(self) -> &'static str {`
- head line 63 (base 63): `match self {`
- head line 64 (base 64): `DeviceKeyError::Key => "key",`
- head line 65 (base 65): `DeviceKeyError::Account => "account",`
- head line 66 (base 66): `DeviceKeyError::Challenge => "challenge",`
- head line 69 (base 69): `}`
- head line 86 (base 86): `pub fn register_statement(account: &str, challenge: &str, key_a: &str, key_b: Option<&str>) -> Strin`
- head line 87 (base 87): `format!(`
- head line 88 (base 88): `"farcooler register-device\naccount {account}\nchallenge {challenge}\nkey-a {key_a}\nkey-b {}\nnode `
- head line 89 (base 89): `key_b.unwrap_or("none"),`
- head line 91 (base 91): `}`
- head line 95 (base 95): `pub fn certify_statement(account: &str, key_a: &str, key_b: Option<&str>) -> String {`
- head line 96 (base 96): `format!(`
- head line 97 (base 97): `"farcooler certify-device\naccount {account}\nkey-a {key_a}\nkey-b {}\nnode none\n",`
- head line 98 (base 98): `key_b.unwrap_or("none"),`
- head line 100 (base 100): `}`
- head line 107 (base 107): `pub fn registration(private_key: &str, account: &str, challenge: &str) -> Result<Registration, Devic`
- head line 108 (base 108): `if !account_ok(account) {`
- head line 109 (base 109): `return Err(DeviceKeyError::Account);`
- head line 110 (base 110): `}`
- head line 111 (base 111): `if !challenge_ok(challenge) {`
- head line 112 (base 112): `return Err(DeviceKeyError::Challenge);`
- head line 113 (base 113): `}`
- head line 114 (base 114): `let key = ed25519_private(private_key)?;`
- head line 115 (base 115): `let public = bare(key.public_key())?;`
- head line 116 (base 116): `let fingerprint = key.public_key().fingerprint(HashAlg::Sha256).to_string();`
- head line 117 (base 117): `let statement = register_statement(account, challenge, &fingerprint, None);`
- head line 118 (base 118): `Ok(Registration { key_a: public, proof_a: sign(&key, REGISTER_NAMESPACE, &statement)? })`
- head line 119 (base 119): `}`
- head line 127 (base 127): `pub fn certificate(`
- head line 128 (base 128): `voucher: &str,`
- head line 129 (base 129): `account: &str,`
- head line 130 (base 130): `key_a: &str,`
- head line 131 (base 131): `key_b: Option<&str>,`
- head line 132 (base 132): `) -> Result<String, DeviceKeyError> {`
- head line 133 (base 133): `if !account_ok(account) {`
- head line 134 (base 134): `return Err(DeviceKeyError::Account);`
- head line 135 (base 135): `}`
- head line 136 (base 136): `let key = ed25519_private(voucher)?;`
- head line 137 (base 137): `let key_a = key_a_fingerprint(key_a)?;`

Lost in `crates/client/src/engine_page.rs`:

- head line 103 (base 103): `pub(crate) fn done(message: &str) -> Self { Self { ok: true, message: message.into(), detail: None }`
- head line 104 (base 104): `pub(crate) fn no(message: &str, detail: Option<String>) -> Self { Self { ok: false, message: message`
- head line 197 (base 197): `pub fn lacks_titles(raw: &serde_json::Value, plan: &Plan) -> bool {`
- head line 198 (base 198): `let named: std::collections::BTreeSet<&str> = plan.cards.iter().map(|c| c.key.as_str()).collect();`
- head line 199 (base 199): `raw["state"]["items"].as_object().is_some_and(|items| items.iter()`
- head line 200 (base 200): `.any(|(id, item)| item["group_of"].is_null() && !named.contains(id.as_str())))`
- head line 201 (base 201): `}`
- head line 204 (base 204): `pub fn with_titles(mut plan: Plan, tasks: &[pb::Task]) -> Plan {`
- head line 205 (base 205): `let named: std::collections::BTreeSet<String> = plan.cards.iter().map(|c| c.key.clone()).collect();`
- head line 206 (base 206): `plan.cards.extend(tasks.iter().filter(|t| !named.contains(&t.key)).map(|t| pb::PlanCard {`
- head line 207 (base 207): `task_id: t.id.clone(), key: t.key.clone(), title: t.title.clone(), status: t.status }));`
- head line 208 (base 208): `plan`
- head line 209 (base 209): `}`
- head line 252 (base 252): `pub fn missing_reason(selection: &Selection) -> Option<Outcome> {`
- head line 253 (base 253): `(selection.kind == Kind::ResolveCancellation`
- head line 254 (base 254): `&& !selection.reason.as_deref().is_some_and(farcooler_workflow::valid_rework_reason))`
- head line 255 (base 255): `.then(|| Outcome::no("Say what you checked, in at most 4096 bytes.", None))`
- head line 256 (base 256): `}`
- head line 259 (base 259): `pub fn receipt_outcome(kind: Kind, reply: &serde_json::Value) -> Outcome {`
- head line 260 (base 260): `let Some(result) = reply.pointer("/receipt/result") else {`
- head line 261 (base 261): `return Outcome::no("The runner’s answer couldn’t be read. Check the refreshed view.", None);`
- head line 263 (base 263): `if result.get("Ok").is_some() {`
- head line 264 (base 264): `return Outcome::done(match kind {`
- head line 265 (base 265): `Kind::Cancel => "Cancellation accepted.",`
- head line 270 (base 270): `}`
- head line 271 (base 271): `match result.get("Err").and_then(|e| e.as_str()) {`
- head line 272 (base 272): `Some("Stale") => Outcome::no(CHANGED, None),`
- head line 275 (base 275): `other => Outcome::no("The runner didn’t do it.", Some(other.map_or_else(|| result["Err"].to_string()`
- head line 277 (base 277): `}`
- head line 281 (base 281): `pub fn draft(id: &str, detail: &pb::TaskDetail) -> Draft {`
- head line 282 (base 282): `match asked(id, detail) {`
- head line 283 (base 283): `Some((note, question, _)) => Draft { id: id.into(), question, note, problem: None },`
- head line 284 (base 284): `None => Draft { id: id.into(), question: String::new(), note: String::new(),`
- head line 285 (base 285): `problem: Some("This draft’s card has no question to answer. Open it on the Board.".into()) },`
- head line 287 (base 287): `}`
- head line 290 (base 290): `fn asked(id: &str, detail: &pb::TaskDetail) -> Option<(String, String, String)> {`
- head line 291 (base 291): `let note = detail.notes.iter().rfind(|n| n.kind == TaskNoteKind::Question as i32)?;`
- head line 292 (base 292): `if note.actor != "manager" { return None; }`
- head line 293 (base 293): `let extra: serde_json::Value = serde_json::from_str(&note.extra_json).ok()?;`
- head line 294 (base 294): `if extra.pointer("/workflow_draft/id")?.as_str()? != id { return None; }`

Lost in `crates/client/src/engine_view.rs`:

- head line 201 (base 201): `pub fn from_workflow_reply(workspace: Uuid, raw: &serde_json::Value, plan: Option<&Plan>, style: Sty`
- head line 202 (base 202): `-> Result<EngineView, SessionError>`
- head line 204 (base 204): `let invalid = |message: &str| SessionError::Protocol(message.into());`
- head line 205 (base 205): `let context: crate::session::workflow::WorkflowContext = serde_json::from_value(raw["context"].clone`
- head line 207 (base 207): `let workspace = workspace.to_string();`
- head line 208 (base 208): `let auth = context.capabilities;`
- head line 209 (base 209): `if context.binding.is_empty() || !auth.inspect || auth.workspace != workspace || auth.epoch == 0 {`
- head line 210 (base 210): `return Err(invalid("Engine inspection is unavailable"));`
- head line 211 (base 211): `}`
- head line 212 (base 212): `let state = if raw["state"].is_null() {`
- head line 213 (base 213): `State::empty(workspace.clone(), auth.epoch)`
- head line 217 (base 217): `if state.workspace != workspace || state.epoch != auth.epoch || state.schema != 1 {`
- head line 219 (base 219): `}`
- head line 220 (base 220): `let definition: Option<Definition> = serde_json::from_value(raw["configuration"]["definition"].clone`
- head line 222 (base 222): `let places = serde_json::from_value(raw["places"].clone()).unwrap_or_default();`
- head line 223 (base 223): `let stops = serde_json::from_value(raw["stops"].clone()).unwrap_or_default();`
- head line 224 (base 224): `Ok(project(&state, definition.as_ref(), &places, &stops, plan, style))`
- head line 225 (base 225): `}`
- head line 234 (base 234): `fn project(state: &State, definition: Option<&Definition>, places: &Places,`
- head line 235 (base 235): `stops: &BTreeMap<String, Stop>, plan: Option<&Plan>, style: Style) -> EngineView`
- head line 237 (base 237): `let cards = plan.iter().flat_map(|plan| &plan.cards).map(|c| (c.key.as_str(), c)).collect();`
- head line 238 (base 238): `let projection = Projection { places, stops, cards, style };`
- head line 239 (base 239): `let mut stations = Vec::new();`
- head line 240 (base 240): `if let Some(definition) = definition {`
- head line 241 (base 241): `stations.extend(definition.stages.iter().enumerate().map(|(index, stage)| Station::new(stage, index,`
- head line 242 (base 242): `}`
- head line 243 (base 243): `let mut joined = BTreeMap::<&str, Vec<Ticket>>::new();`
- head line 244 (base 244): `let mut agents = Vec::new();`
- head line 245 (base 245): `for (id, item) in &state.items {`
- head line 246 (base 246): `if item.group_of.is_some() || matches!(item.phase, Phase::Done | Phase::Cancelled) { continue; }`
- head line 247 (base 247): `let lead = item.follows.as_ref().and_then(|id| state.items.get_key_value(id));`
- head line 248 (base 248): `let (run_owner, item) = lead.unwrap_or((id, item));`
- head line 249 (base 249): `let Some(stage) = item.definition.stages.get(item.stage) else { continue; };`
- head line 250 (base 250): `let ticket = projection.ticket(id, run_owner, item, stage, state);`
- head line 251 (base 251): `if run_owner == id {`
- head line 252 (base 252): `if let Some(agent) = projection.agent(id, item, stage, &ticket) { agents.push(agent); }`
- head line 254 (base 254): `if let Some(group) = item.grouped_in.as_deref().filter(|g| state.items.get(*g).is_some_and(|i| i.gro`
- head line 255 (base 255): `joined.entry(group).or_default().push(ticket);`
- head line 256 (base 256): `continue;`
- head line 257 (base 257): `}`

Lost in `crates/client/src/enroll_view.rs`:

- head line 76 (base 76): `fn named(runner: Option<String>) -> String {`
- head line 77 (base 77): `runner.unwrap_or_else(|| "this runner".into())`
- head line 78 (base 78): `}`
- head line 80 (base 80): `pub fn words(say: Say) -> String {`
- head line 81 (base 81): `match say {`
- head line 93 (base 93): `Say::LastHeard { at, now } => last_heard(at, now),`
- head line 97 (base 97): `Say::Invitation { by, name, level } => invitation(by, &name, &level),`
- head line 99 (base 99): `Say::DeclineRunner { name } => format!("Decline the Invitation to {name}"),`
- head line 100 (base 100): `Say::DevicesTitle { runner } => format!("Devices on {}", named(runner)),`
- head line 109 (base 109): `Say::Removed { device, done, failed, offline } => removed(&device, &done, failed, &offline),`
- head line 110 (base 110): `Say::CodeRefused { word } => code_refused(&word).into(),`
- head line 119 (base 119): `Say::ConnectOrigin { created_at, now, place, here, country, warn } => connect_origin(created_at, now`
- head line 120 (base 120): `Say::ConnectDoes { name } => format!(`
- head line 121 (base 121): `"{name} will be able to send notifications to your phone and this browser, and will show in your run`
- head line 124 (base 124): `Say::ConnectRefused { word, command } => match word.as_str() {`
- head line 125 (base 125): `"wrong" => format!("That code didn’t work. It may have expired or been used. Run `{command}` again f`
- head line 126 (base 126): `"limited" => "That’s too many tries for now. Check the code on the runner, then try again later.".in`
- head line 127 (base 127): `_ => "Far Cooler couldn’t reach the relay. Check your connection, then try again.".into(),`
- head line 129 (base 129): `Say::ConnectAnswerTitle { name } => format!("Now answer y on {name}"),`
- head line 131 (base 131): `Say::ConnectAddBrowser { name } => format!(`
- head line 132 (base 132): `"Connecting puts {name} in your account, but it doesn’t let any browser in. Only a command run on th`
- head line 136 (base 136): `Say::ConnectedFrom { place } => format!("Connected from {place}"),`
- head line 142 (base 142): `}`
- head line 144 (base 144): `fn connect_origin(created_at: i64, now: i64, place: Option<String>, here: Option<String>, country: O`
- head line 145 (base 145): `let minutes = (now - created_at).max(0) / 60_000;`
- head line 146 (base 146): `let when = match minutes {`
- head line 147 (base 147): `0 => "just now".to_string(),`
- head line 148 (base 148): `1 => "1 minute ago".to_string(),`
- head line 149 (base 149): `n => format!("{n} minutes ago"),`
- head line 151 (base 151): `let from = place.filter(|p| !p.is_empty()).map(|p| format!(" from {p}")).unwrap_or_default();`
- head line 152 (base 152): `let said = format!("Requested {when}{from}.");`
- head line 153 (base 153): `match (warn, here, country) {`
- head line 154 (base 154): `(true, Some(here), Some(country)) => format!(`
- head line 155 (base 155): `"{said} You’re in {here}, not {country}. If you didn’t run the command on a computer there yourself,`
- head line 157 (base 157): `_ => said,`
- head line 159 (base 159): `}`
- head line 167 (base 167): `fn invitation(by: Option<String>, name: &str, level: &str) -> String {`
- head line 168 (base 168): `let who = by.filter(|b| !b.trim().is_empty()).unwrap_or_else(|| "An admin".into());`
- head line 169 (base 169): `let level = if level == "viewer" { "a Viewer" } else { "a Member" };`
- head line 170 (base 170): `format!(`

Lost in `crates/client/src/event_json.rs`:

- head line 21 (base 21): `pub fn task_parts(parts: &[i32]) -> Vec<&'static str> {`
- head line 23 (base 23): `parts`
- head line 24 (base 24): `.iter()`
- head line 25 (base 25): `.filter_map(|part| match TaskPart::try_from(*part).ok()? {`
- head line 27 (base 27): `TaskPart::Status => Some("status"),`
- head line 28 (base 28): `TaskPart::Notes => Some("notes"),`
- head line 30 (base 30): `})`
- head line 32 (base 32): `}`
- head line 36 (base 36): `pub fn event_json(event: &Event) -> Option<Value> {`
- head line 37 (base 37): `let id = |bytes: &[u8]| some_uuid(Some(bytes)).map(|id| id.to_string());`
- head line 38 (base 38): `Some(match event.payload.as_ref()? {`
- head line 51 (base 51): `Payload::FleetChanged(_) => json!({ "kind": "fleet_changed" }),`
- head line 55 (base 55): `Payload::TaskChanged(t) => json!({`
- head line 56 (base 56): `"kind": "task_changed",`
- head line 57 (base 57): `"task": id(&t.task_id),`
- head line 58 (base 58): `"repository": uuid_of(&t.repository_id).to_string(),`
- head line 61 (base 61): `"workspace": some_uuid(t.workspace_id.as_deref()).map(|id| id.to_string()),`
- head line 62 (base 62): `"fromWorkspace": some_uuid(t.from_workspace_id.as_deref()).map(|id| id.to_string()),`
- head line 65 (base 65): `"boardRevision": t.board_revision,`
- head line 66 (base 66): `"fromBoardRevision": t.from_board_revision,`
- head line 67 (base 67): `"actor": t.actor,`
- head line 70 (base 70): `"parts": task_parts(&t.parts),`
- head line 72 (base 72): `Payload::EventsMissed(_) => json!({ "kind": "events_missed" }),`
- head line 73 (base 73): `Payload::NeedsYouChanged(_) => json!({ "kind": "needs_you_changed" }),`
- head line 89 (base 89): `}`
- head line 97 (base 97): `fn of(payload: Payload) -> Value {`
- head line 98 (base 98): `event_json(&Event { payload: Some(payload), ..Default::default() }).expect("a payload")`
- head line 99 (base 99): `}`
- head line 101 (base 101): `fn bytes(id: Uuid) -> bytes::Bytes {`
- head line 102 (base 102): `bytes::Bytes::copy_from_slice(id.as_bytes())`
- head line 103 (base 103): `}`
- head line 106 (base 106): `fn a_task_change_names_the_boards_it_touched() {`
- head line 107 (base 107): `let (task, repository, board, left) = (Uuid::from_u128(1), Uuid::from_u128(2), Uuid::from_u128(3), U`
- head line 108 (base 108): `let json = of(Payload::TaskChanged(TaskChanged {`
- head line 109 (base 109): `task_id: bytes(task),`
- head line 110 (base 110): `repository_id: bytes(repository),`
- head line 111 (base 111): `actor: "user".into(),`
- head line 112 (base 112): `workspace_id: Some(bytes(board)),`
- head line 113 (base 113): `from_workspace_id: Some(bytes(left)),`
- head line 114 (base 114): `parts: vec![],`

Lost in `crates/client/src/ffi.rs`:

- head line 152 (base 152): `fn push(&mut self, notice: String) {`
- head line 153 (base 153): `if self.pending.iter().any(|held| *held == notice) {`
- head line 154 (base 154): `return;`
- head line 155 (base 155): `}`
- head line 156 (base 156): `if self.pending.len() >= EVENT_QUEUE_LIMIT {`
- head line 159 (base 159): `let released = event_line(&crate::session::FleetEvent::Released);`
- head line 160 (base 160): `let kept = notice == released || self.pending.contains(&released);`
- head line 161 (base 161): `self.pending.clear();`
- head line 162 (base 162): `self.pending.push_back(json!({ "event": "resync" }).to_string());`
- head line 163 (base 163): `if kept {`
- head line 164 (base 164): `self.pending.push_back(released);`
- head line 165 (base 165): `}`
- head line 166 (base 166): `return;`
- head line 167 (base 167): `}`
- head line 168 (base 168): `self.pending.push_back(notice);`
- head line 169 (base 169): `}`
- head line 173 (base 173): `fn opening(&mut self) -> u64 {`
- head line 174 (base 174): `self.generation += 1;`
- head line 175 (base 175): `self.live = false;`
- head line 176 (base 176): `self.generation`
- head line 177 (base 177): `}`
- head line 179 (base 179): `fn opened(&mut self, generation: u64) {`
- head line 180 (base 180): `if self.generation == generation {`
- head line 181 (base 181): `self.live = true;`
- head line 183 (base 183): `}`
- head line 185 (base 185): `fn closed(&mut self, generation: u64) {`
- head line 186 (base 186): `if self.generation == generation {`
- head line 187 (base 187): `self.live = false;`
- head line 188 (base 188): `}`
- head line 189 (base 189): `}`
- head line 198 (base 198): `fn event_line(what: &crate::session::FleetEvent) -> String {`
- head line 200 (base 200): `match what {`
- head line 201 (base 201): `FleetEvent::Fleet => json!({ "event": "fleet" }),`
- head line 202 (base 202): `FleetEvent::Resync => json!({ "event": "resync" }),`
- head line 203 (base 203): `FleetEvent::NeedsYou => json!({ "event": "needs_you" }),`
- head line 204 (base 204): `FleetEvent::Released => json!({ "event": "released" }),`
- head line 205 (base 205): `FleetEvent::Plan { workspace } => json!({ "event": "plan", "workspace": workspace.to_string() }),`
- head line 207 (base 207): `json!({ "event": "change_set", "worktree": worktree.to_string() })`
- head line 210 (base 210): `json!({ "event": "stack", "repository": repository.to_string() })`
- head line 230 (base 230): `FleetEvent::Reads { workspace, floor_ms, opened } => json!({`

Lost in `crates/client/src/ffi/answers_args.rs`:

- head line 14 (base 14): `pub(super) fn answers(method: &str, args: &Value) -> Result<HashMap<String, String>, SessionError> {`
- head line 15 (base 15): `match args.get("answers") {`
- head line 16 (base 16): `None | Some(Value::Null) => Ok(HashMap::new()),`
- head line 17 (base 17): `Some(given) => serde_json::from_value(given.clone())`
- head line 18 (base 18): `.map_err(|_| SessionError::Protocol(format!("{method} needs answers as an object of strings"))),`
- head line 20 (base 20): `}`
- head line 28 (base 28): `fn answers_are_an_object_of_strings_or_none() {`
- head line 29 (base 29): `assert!(answers("m", &json!({})).unwrap().is_empty());`
- head line 30 (base 30): `assert!(answers("m", &json!({ "answers": null })).unwrap().is_empty());`
- head line 31 (base 31): `let given = answers("m", &json!({ "answers": { "Which color?": "Blue" } })).unwrap();`
- head line 32 (base 32): `assert_eq!(given["Which color?"], "Blue");`
- head line 33 (base 33): `assert!(answers("m", &json!({ "answers": ["Blue"] })).is_err(), "a list names no question");`
- head line 34 (base 34): `assert!(answers("m", &json!({ "answers": { "Which color?": 1 } })).is_err(), "an answer is words");`
- head line 35 (base 35): `}`

Lost in `crates/client/src/ffi/approval_args.rs`:

- head line 12 (base 12): `fn text<'a>(args: &'a Value, key: &str) -> &'a str {`
- head line 13 (base 13): `args.get(key).and_then(Value::as_str).map(str::trim).unwrap_or_default()`
- head line 14 (base 14): `}`
- head line 21 (base 21): `pub(super) async fn call(session: &Session, method: &str, args: &Value) -> Result<Value, SessionErro`
- head line 22 (base 22): `match method {`
- head line 24 (base 24): `"approval.ask" => Ok(waiting(&session.approval_ask(text(args, "method"), args.get("args").unwrap_or(`
- head line 25 (base 25): `"approval.status" => Ok(waiting(&session.approval_status(text(args, "id")).await?)),`
- head line 29 (base 29): `"approval.list" => Ok(json!({ "items": session.approval_list(text(args, "hostPin")).await? })),`
- head line 32 (base 32): `let signature = base64::decode(text(args, "signature")).filter(|b| !b.is_empty());`
- head line 33 (base 33): `let signature = signature.ok_or_else(|| SessionError::Protocol("approval.grant needs a signature in `
- head line 36 (base 36): `_ => Ok(waiting(&session.approval_deny(text(args, "id")).await?)),`
- head line 38 (base 38): `}`

Lost in `crates/client/src/ffi/board_reads_args.rs`:

- head line 13 (base 13): `pub(super) fn mark_read_of(args: &Value) -> Result<(Uuid, MarkRead), SessionError> {`
- head line 15 (base 15): `let needs = |what: &str| SessionError::Protocol(format!("{METHOD} needs {what}"));`
- head line 16 (base 16): `let id = |v: Option<&Value>, what: &str| {`
- head line 17 (base 17): `v.and_then(Value::as_str).and_then(|s| s.parse::<Uuid>().ok()).ok_or_else(|| needs(what))`
- head line 18 (base 18): `};`
- head line 19 (base 19): `let workspace = id(args.get("workspace"), "a workspace")?;`
- head line 20 (base 20): `let floor_ms = match args.get("floor_ms") {`
- head line 21 (base 21): `None | Some(Value::Null) => None,`
- head line 22 (base 22): `Some(v) => Some(v.as_i64().ok_or_else(|| needs("a floor_ms that is a number"))?),`
- head line 24 (base 24): `let mut opened = Vec::new();`
- head line 25 (base 25): `for mark in args.get("opened").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default() {`
- head line 26 (base 26): `let task = id(mark.get("task_id"), "a task_id in each opened mark")?;`
- head line 27 (base 27): `let ms = mark.get("opened_ms").and_then(Value::as_i64).ok_or_else(|| needs("an opened_ms in each ope`
- head line 28 (base 28): `opened.push((task, ms));`
- head line 30 (base 30): `Ok((workspace, MarkRead { floor_ms, opened }))`
- head line 31 (base 31): `}`
- head line 40 (base 40): `fn the_arguments_an_app_passes_become_the_write() {`
- head line 41 (base 41): `let (ws, task) = (Uuid::now_v7(), Uuid::now_v7());`
- head line 42 (base 42): `let args = json!({`
- head line 43 (base 43): `"workspace": ws.to_string(),`
- head line 44 (base 44): `"floor_ms": 5,`
- head line 45 (base 45): `"opened": [{ "task_id": task.to_string(), "opened_ms": 9 }],`
- head line 47 (base 47): `assert_eq!(`
- head line 48 (base 48): `mark_read_of(&args).unwrap(),`
- head line 49 (base 49): `(ws, MarkRead { floor_ms: Some(5), opened: vec![(task, 9)] })`
- head line 51 (base 51): `let open = json!({ "workspace": ws.to_string(), "opened": [{ "task_id": task.to_string(), "opened_ms`
- head line 52 (base 52): `assert_eq!(mark_read_of(&open).unwrap().1.floor_ms, None, "an open raises no floor");`
- head line 53 (base 53): `}`
- head line 56 (base 56): `fn a_mark_with_no_time_is_refused_and_never_means_now() {`
- head line 57 (base 57): `let ws = Uuid::now_v7().to_string();`
- head line 58 (base 58): `let task = Uuid::now_v7().to_string();`
- head line 59 (base 59): `for args in [`
- head line 60 (base 60): `json!({}),`
- head line 61 (base 61): `json!({ "workspace": ws, "opened": [{ "task_id": task }] }),`
- head line 62 (base 62): `json!({ "workspace": ws, "opened": [{ "opened_ms": 3 }] }),`
- head line 63 (base 63): `json!({ "workspace": ws, "floor_ms": "soon" }),`
- head line 64 (base 64): `] {`
- head line 65 (base 65): `assert!(matches!(mark_read_of(&args), Err(SessionError::Protocol(_))), "{args}");`
- head line 67 (base 67): `}`
- head line 71 (base 71): `fn the_event_line_is_the_state() {`

Lost in `crates/client/src/ffi/calls.rs`:

- head line 39 (base 39): `pub(super) fn queue(`
- head line 40 (base 40): `session: &Session,`
- head line 41 (base 41): `method: &str,`
- head line 42 (base 42): `args: &Value,`
- head line 43 (base 43): `) -> Option<Result<Pending, SessionError>> {`
- head line 44 (base 44): `let terminal = || {`
- head line 45 (base 45): `args.get("terminal")`
- head line 46 (base 46): `.and_then(|v| v.as_str())`
- head line 47 (base 47): `.and_then(|s| s.parse::<uuid::Uuid>().ok())`
- head line 48 (base 48): `.ok_or_else(|| SessionError::Protocol(format!("{method} needs a terminal")))`
- head line 49 (base 49): `};`
- head line 53 (base 53): `match method {`
- head line 54 (base 54): `"terminal.write" => Some((|| {`
- head line 55 (base 55): `let hex = args.get("hex").and_then(|v| v.as_str()).unwrap_or_default();`
- head line 56 (base 56): `let bytes = super::decode_hex(hex)`
- head line 58 (base 58): `session.start_write(terminal()?, bytes)`
- head line 61 (base 61): `Some(terminal().and_then(|t| session.start_resize(t, number("columns", 80), number("rows", 24))))`
- head line 65 (base 65): `}`
- head line 80 (base 80): `fn send(&self, runtime: &tokio::runtime::Handle, terminal: uuid::Uuid, job: InputJob) {`
- head line 81 (base 81): `let mut lanes = locked(&self.0);`
- head line 82 (base 82): `let lane = lanes.entry(terminal).or_insert_with(|| {`
- head line 83 (base 83): `let (tx, mut jobs) = mpsc::unbounded_channel::<InputJob>();`
- head line 84 (base 84): `runtime.spawn(async move {`
- head line 85 (base 85): `while let Some(job) = jobs.recv().await {`
- head line 86 (base 86): `job();`
- head line 89 (base 89): `tx`
- head line 90 (base 90): `});`
- head line 92 (base 92): `let _ = lane.send(job);`
- head line 93 (base 93): `}`
- head line 98 (base 98): `pub(super) fn queue_in_turn(`
- head line 99 (base 99): `lanes: &Lanes,`
- head line 100 (base 100): `runtime: &tokio::runtime::Handle,`
- head line 101 (base 101): `session: &Arc<Session>,`
- head line 102 (base 102): `method: &str,`
- head line 103 (base 103): `args: &Value,`
- head line 104 (base 104): `) -> Option<oneshot::Receiver<Result<Pending, SessionError>>> {`
- head line 105 (base 105): `if !matches!(method, "terminal.write" | "terminal.resize") {`
- head line 106 (base 106): `return None;`
- head line 107 (base 107): `}`
- head line 108 (base 108): `let (tx, rx) = oneshot::channel();`

Lost in `crates/client/src/ffi/claude_sign_in_args.rs`:

- head line 12 (base 12): `fn text<'a>(args: &'a Value, key: &str) -> &'a str {`
- head line 13 (base 13): `args.get(key).and_then(Value::as_str).map(str::trim).unwrap_or_default()`
- head line 14 (base 14): `}`
- head line 16 (base 16): `fn needs(method: &str, key: &str) -> SessionError {`
- head line 17 (base 17): `SessionError::Protocol(format!("{method} needs a {key}"))`
- head line 18 (base 18): `}`
- head line 20 (base 20): `pub(super) async fn call(session: &Session, method: &str, args: &Value) -> Result<Value, SessionErro`
- head line 21 (base 21): `let handle = || Some(text(args, "handle")).filter(|h| !h.is_empty()).ok_or_else(|| needs(method, "ha`
- head line 22 (base 22): `let sign_in = || text(args, "session").parse::<uuid::Uuid>().map_err(|_| needs(method, "session"));`
- head line 23 (base 23): `match method {`
- head line 25 (base 25): `let started = session.claude_sign_in(handle()?).await?;`
- head line 34 (base 34): `let code = args.get("code").and_then(Value::as_str).unwrap_or_default();`
- head line 35 (base 35): `Ok(claude_login_json(&session.claude_sign_in_finish(sign_in()?, code).await?))`
- head line 37 (base 37): `"claude.sign_in_cancel" => Ok(claude_login_json(&session.claude_sign_in_cancel(sign_in()?).await?)),`
- head line 38 (base 38): `"claude.sign_out" => Ok(claude_login_json(&session.claude_sign_out(handle()?).await?)),`
- head line 41 (base 41): `}`

Lost in `crates/client/src/ffi/device_keys.rs`:

- head line 29 (base 29): `pub unsafe extern "C" fn farcooler_client_device_registration(`
- head line 30 (base 30): `private_key: *const c_char,`
- head line 31 (base 31): `account: *const c_char,`
- head line 32 (base 32): `challenge: *const c_char,`
- head line 33 (base 33): `out: *mut u8,`
- head line 34 (base 34): `capacity: usize,`
- head line 35 (base 35): `) -> usize {`
- head line 36 (base 36): `guarded(0, || {`
- head line 37 (base 37): `let private_key = unsafe { read_str(private_key) }.unwrap_or_default();`
- head line 38 (base 38): `let account = unsafe { read_str(account) }.unwrap_or_default();`
- head line 39 (base 39): `let challenge = unsafe { read_str(challenge) }.unwrap_or_default();`
- head line 40 (base 40): `let answer = match crate::device_keys::registration(&private_key, &account, &challenge) {`
- head line 41 (base 41): `Ok(made) => json!({ "keyA": made.key_a, "proofA": made.proof_a }),`
- head line 42 (base 42): `Err(error) => json!({ "error": error.word() }),`
- head line 44 (base 44): `spill(&answer.to_string(), out, capacity)`
- head line 45 (base 45): `})`
- head line 46 (base 46): `}`
- head line 65 (base 65): `pub unsafe extern "C" fn farcooler_client_device_certificate(`
- head line 66 (base 66): `voucher: *const c_char,`
- head line 67 (base 67): `account: *const c_char,`
- head line 68 (base 68): `key_a: *const c_char,`
- head line 69 (base 69): `out: *mut u8,`
- head line 70 (base 70): `capacity: usize,`
- head line 71 (base 71): `) -> usize {`
- head line 72 (base 72): `guarded(0, || {`
- head line 73 (base 73): `let voucher = unsafe { read_str(voucher) }.unwrap_or_default();`
- head line 74 (base 74): `let account = unsafe { read_str(account) }.unwrap_or_default();`
- head line 75 (base 75): `let key_a = unsafe { read_str(key_a) }.unwrap_or_default();`
- head line 76 (base 76): `let answer = match crate::device_keys::certificate_for_scanned(&voucher, &account, &key_a) {`
- head line 77 (base 77): `Ok(certificate) => json!({ "certificate": certificate }),`
- head line 78 (base 78): `Err(error) => json!({ "error": error.word() }),`
- head line 80 (base 80): `spill(&answer.to_string(), out, capacity)`
- head line 81 (base 81): `})`
- head line 82 (base 82): `}`
- head line 86 (base 86): `pub(super) async fn rekey_call(`
- head line 87 (base 87): `session: &crate::session::Session,`
- head line 88 (base 88): `args: &serde_json::Value,`
- head line 89 (base 89): `) -> Result<serde_json::Value, crate::session::SessionError> {`
- head line 90 (base 90): `let text = |name: &str| args.get(name).and_then(serde_json::Value::as_str).unwrap_or_default().to_st`
- head line 91 (base 91): `let (key, id, proof) = (text("publicKey"), text("clientId"), text("proof"));`

Lost in `crates/client/src/ffi/files_args.rs`:

- head line 14 (base 14): `pub(super) fn place_of(method: &str, args: &Value) -> Result<(FilesPlace, String), SessionError> {`
- head line 15 (base 15): `let worktree = args.get("worktree").and_then(Value::as_str).filter(|s| !s.is_empty());`
- head line 16 (base 16): `let folder = args.get("folder").and_then(Value::as_str).filter(|s| !s.is_empty());`
- head line 17 (base 17): `let place = match (worktree, folder) {`
- head line 19 (base 19): `id.parse::<Uuid>().map_err(|_| SessionError::Protocol(format!("{method} needs a worktree")))?,`
- head line 21 (base 21): `(None, Some(name)) => FilesPlace::Folder(name.to_string()),`
- head line 22 (base 22): `_ => return Err(SessionError::Protocol(format!("{method} needs a worktree or a folder, and not both"`
- head line 24 (base 24): `let path = args.get("path").and_then(Value::as_str).unwrap_or_default().to_string();`
- head line 25 (base 25): `Ok((place, path))`
- head line 26 (base 26): `}`
- head line 29 (base 29): `pub(super) async fn call(session: &Session, method: &str, args: &Value) -> Result<Value, SessionErro`
- head line 30 (base 30): `match method {`
- head line 32 (base 32): `let (place, path) = place_of(method, args)?;`
- head line 33 (base 33): `session.list_dir(&place, &path).await`
- head line 36 (base 36): `let (place, path) = place_of(method, args)?;`
- head line 37 (base 37): `session.read_file(&place, &path).await`
- head line 40 (base 40): `let worktree = args`
- head line 41 (base 41): `.get("worktree")`
- head line 42 (base 42): `.and_then(Value::as_str)`
- head line 44 (base 44): `.ok_or_else(|| SessionError::Protocol(format!("{method} needs a worktree")))?;`
- head line 51 (base 51): `}`
- head line 56 (base 56): `pub(super) fn read_only_folders(host: &farcooler_protocol::v1::Host, reports: bool) -> Option<Vec<&s`
- head line 57 (base 57): `reports.then(|| host.read_only_folders.iter().map(|f| f.name.as_str()).collect())`
- head line 58 (base 58): `}`
- head line 65 (base 65): `fn exactly_one_place_is_named() {`
- head line 66 (base 66): `let wt = Uuid::now_v7();`
- head line 67 (base 67): `let ok = place_of("m", &json!({ "worktree": wt.to_string(), "path": "src" })).unwrap();`
- head line 68 (base 68): `assert_eq!(ok, (FilesPlace::Worktree(wt), "src".to_string()));`
- head line 69 (base 69): `let ok = place_of("m", &json!({ "folder": "logs" })).unwrap();`
- head line 70 (base 70): `assert_eq!(ok, (FilesPlace::Folder("logs".into()), String::new()));`
- head line 71 (base 71): `assert!(place_of("m", &json!({ "worktree": wt.to_string(), "folder": "logs" })).is_err());`
- head line 72 (base 72): `assert!(place_of("m", &json!({ "path": "src" })).is_err());`
- head line 73 (base 73): `assert!(place_of("m", &json!({ "worktree": "not-a-uuid" })).is_err());`
- head line 74 (base 74): `}`
- head line 77 (base 77): `fn host_names_the_folders_only_when_the_runner_reports_them() {`
- head line 78 (base 78): `let host = farcooler_protocol::v1::Host {`
- head line 79 (base 79): `read_only_folders: vec![farcooler_protocol::v1::ReadOnlyFolder { name: "logs".into(), path: "/var/lo`
- head line 80 (base 80): `..Default::default()`
- head line 81 (base 81): `};`
- head line 82 (base 82): `assert_eq!(read_only_folders(&host, true), Some(vec!["logs"]));`

Lost in `crates/client/src/ffi/images_arg.rs`:

- head line 9 (base 9): `pub(super) fn images(args: &serde_json::Value) -> Vec<(String, Vec<u8>)> {`
- head line 10 (base 10): `let Some(items) = args.get("images").and_then(|v| v.as_array()) else { return Vec::new() };`
- head line 11 (base 11): `items`
- head line 12 (base 12): `.iter()`
- head line 13 (base 13): `.filter_map(|item| {`
- head line 14 (base 14): `let mime = item.get("mime")?.as_str()?.to_string();`
- head line 15 (base 15): `let data = farcooler_core::base64::decode(item.get("base64")?.as_str()?)?;`
- head line 16 (base 16): `Some((mime, data))`
- head line 17 (base 17): `})`
- head line 19 (base 19): `}`
- head line 23 (base 23): `pub(super) fn files(args: &serde_json::Value) -> Vec<(String, Vec<u8>)> {`
- head line 24 (base 24): `let Some(items) = args.get("files").and_then(|v| v.as_array()) else { return Vec::new() };`
- head line 25 (base 25): `items`
- head line 26 (base 26): `.iter()`
- head line 27 (base 27): `.filter_map(|item| {`
- head line 28 (base 28): `let name = item.get("name")?.as_str()?.to_string();`
- head line 29 (base 29): `let data = farcooler_core::base64::decode(item.get("base64")?.as_str()?)?;`
- head line 30 (base 30): `Some((name, data))`
- head line 31 (base 31): `})`
- head line 33 (base 33): `}`

Lost in `crates/client/src/ffi/reach.rs`:

- head line 19 (base 19): `pub(super) async fn open(config: &str) -> Result<Session, Value> {`
- head line 20 (base 20): `let writer_instance = serde_json::from_str::<Value>(config).ok()`
- head line 21 (base 21): `.and_then(|value| uuid::Uuid::parse_str(value.get("writer_client_instance")?.as_str()?).ok())`
- head line 24 (base 24): `if let Some(socket) = socket_of(config) {`
- head line 25 (base 25): `if both(config) || !socket.starts_with('/') {`
- head line 26 (base 26): `return Err(json!({ "error": "a socket is an absolute path, named without a host or a token", "troubl`
- head line 27 (base 27): `}`
- head line 28 (base 28): `return Session::connect_local_with_writer_instance(std::path::Path::new(&socket), writer_instance)`
- head line 29 (base 29): `.await.map_err(|e| connect_failure(&e));`
- head line 39 (base 39): `}`
- head line 42 (base 42): `fn socket_of(config: &str) -> Option<String> {`
- head line 43 (base 43): `let value: Value = serde_json::from_str(config).ok()?;`
- head line 44 (base 44): `value.get("socket").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)`
- head line 45 (base 45): `}`
- head line 49 (base 49): `fn both(config: &str) -> bool {`
- head line 50 (base 50): `let Ok(value) = serde_json::from_str::<Value>(config) else { return false };`
- head line 51 (base 51): `["host", "token"].iter().any(|key| value.get(*key).is_some_and(|v| !v.is_null()))`
- head line 52 (base 52): `}`
- head line 56 (base 56): `pub(super) fn push_connect(queue: &Arc<Mutex<VecDeque<String>>>, ticket: u64, outcome: Result<Value,`
- head line 57 (base 57): `let payload = match outcome {`
- head line 58 (base 58): `Ok(value) => json!({ "ticket": ticket, "ok": true, "result": value }),`
- head line 60 (base 60): `failure["ticket"] = json!(ticket);`
- head line 61 (base 61): `failure["ok"] = json!(false);`
- head line 62 (base 62): `failure`
- head line 65 (base 65): `locked(queue).push_back(payload.to_string());`
- head line 66 (base 66): `}`
- head line 73 (base 73): `fn a_socket_names_the_local_runner_and_nothing_else_does() {`
- head line 74 (base 74): `assert_eq!(socket_of(r#"{"socket":"/fixture/fc/farcoolerd.sock"}"#).as_deref(), Some("/fixture/fc/fa`
- head line 75 (base 75): `assert_eq!(socket_of(r#"{"socket":""}"#), None);`
- head line 76 (base 76): `assert_eq!(socket_of(r#"{"host":"box","user":"me"}"#), None);`
- head line 77 (base 77): `}`
- head line 80 (base 80): `async fn a_socket_beside_a_host_or_a_token_or_relative_is_refused() {`
- head line 81 (base 81): `for config in [`
- head line 82 (base 82): `r#"{"socket":"/fixture/fc/farcoolerd.sock","host":"box"}"#,`
- head line 83 (base 83): `r#"{"socket":"/fixture/fc/farcoolerd.sock","token":"tc-x"}"#,`
- head line 84 (base 84): `r#"{"socket":"farcoolerd.sock"}"#,`
- head line 85 (base 85): `] {`
- head line 86 (base 86): `let failure = open(config).await.err().expect(config);`
- head line 87 (base 87): `assert_eq!(failure["trouble"], BAD_CONFIG, "{config}");`
- head line 88 (base 88): `}`

Lost in `crates/client/src/ffi/rep_args.rs`:

- head line 12 (base 12): `pub(super) async fn start(session: &Session, args: &Value) -> Result<Value, SessionError> {`
- head line 14 (base 14): `let workspace = args`
- head line 15 (base 15): `.get("workspace")`
- head line 16 (base 16): `.and_then(Value::as_str)`
- head line 17 (base 17): `.and_then(|s| s.parse::<uuid::Uuid>().ok())`
- head line 18 (base 18): `.ok_or_else(|| SessionError::Protocol(format!("{METHOD} needs a workspace")))?;`
- head line 19 (base 19): `let handle = args.get("handle").and_then(Value::as_str).map(str::trim).unwrap_or_default();`
- head line 20 (base 20): `if handle.is_empty() {`
- head line 21 (base 21): `return Err(SessionError::Protocol(format!("{METHOD} needs a handle")));`
- head line 22 (base 22): `}`
- head line 23 (base 23): `let started = session.start_rep(workspace, handle).await?;`
- head line 24 (base 24): `Ok(json!({`
- head line 25 (base 25): `"id": uuid_of(&started.terminal_id).to_string(),`
- head line 26 (base 26): `"desk": started.desk_task_key,`
- head line 27 (base 27): `"claude_account": started.claude_account,`
- head line 28 (base 28): `}))`
- head line 29 (base 29): `}`
- head line 34 (base 34): `pub(super) async fn set_own_login(session: &Session, args: &Value) -> Result<Value, SessionError> {`
- head line 36 (base 36): `let harness = args.get("harness").and_then(Value::as_str).map(str::trim).unwrap_or_default();`
- head line 37 (base 37): `let on = args.get("on").and_then(Value::as_bool).ok_or_else(|| SessionError::Protocol(format!("{METH`
- head line 38 (base 38): `Ok(crate::members_json::members_json(&session.set_own_login(harness, on).await?))`
- head line 39 (base 39): `}`
- head line 44 (base 44): `pub(super) async fn set_role(session: &Session, args: &Value) -> Result<Value, SessionError> {`
- head line 46 (base 46): `let field = |name: &str| args.get(name).and_then(Value::as_str).map(str::trim).unwrap_or_default();`
- head line 47 (base 47): `let (handle, role) = (field("handle"), field("role"));`
- head line 48 (base 48): `if handle.is_empty() || role.is_empty() {`
- head line 49 (base 49): `return Err(SessionError::Protocol(format!("{METHOD} needs a handle and a role")));`
- head line 50 (base 50): `}`
- head line 51 (base 51): `Ok(crate::members_json::members_json(&session.set_role(handle, role).await?))`
- head line 52 (base 52): `}`

Lost in `crates/client/src/ffi/revoke_args.rs`:

- head line 8 (base 8): `pub(super) fn with_added(args: &Value) -> bool {`
- head line 9 (base 9): `args.get("withAdded").and_then(Value::as_bool).unwrap_or(false)`
- head line 10 (base 10): `}`
- head line 18 (base 18): `fn only_an_explicit_true_takes_the_devices_it_added() {`
- head line 19 (base 19): `assert!(with_added(&json!({ "clientId": "phone-1", "withAdded": true })));`
- head line 20 (base 20): `assert!(!with_added(&json!({ "clientId": "phone-1", "withAdded": false })));`
- head line 21 (base 21): `assert!(!with_added(&json!({ "clientId": "phone-1" })), "absent is the one device");`
- head line 22 (base 22): `assert!(!with_added(&json!({ "clientId": "phone-1", "withAdded": "true" })), "a string is not a yes"`
- head line 23 (base 23): `}`

Lost in `crates/client/src/ffi/route.rs`:

- head line 18 (base 18): `pub(super) fn route(method: Method) -> Option<&'static str> {`
- head line 19 (base 19): `match method {`
- head line 20 (base 20): `Method::WorkspaceSetWorkflow | Method::WorkflowEnqueue | Method::WorkflowGet | Method::WorkflowAppro`
- head line 22 (base 22): `Method::AgentFile => None,`
- head line 100 (base 100): `| Method::TerminalBringDraft => Some(method.name()),`
- head line 105 (base 105): `Method::RulingSet => Some("ruling.keep"),`
- head line 106 (base 106): `Method::RulingKeepAll => Some(method.name()),`
- head line 107 (base 107): `Method::ThemeList => Some("themes"),`
- head line 108 (base 108): `Method::RepositoryList => Some("repositories"),`
- head line 109 (base 109): `Method::NeedsYouList => Some("needs_you"),`
- head line 110 (base 110): `Method::WorktreeList | Method::TerminalList => Some("fleet"),`
- head line 112 (base 112): `Method::HostGet => None,`
- head line 114 (base 114): `Method::DaemonShutdown => None,`
- head line 119 (base 119): `Method::TerminalTell => None,`
- head line 122 (base 122): `Method::MessageSend => None,`
- head line 125 (base 125): `Method::SettingsSetProjector => None,`
- head line 130 (base 130): `Method::MemberList | Method::RepStart => Some(method.name()),`
- head line 131 (base 131): `Method::MemberSet | Method::MemberRemove => None,`
- head line 133 (base 133): `Method::MemberSetOwnLogin => Some(method.name()),`
- head line 136 (base 136): `Method::MemberConnectors => None,`
- head line 139 (base 139): `Some(method.name())`
- head line 143 (base 143): `Method::RepositorySurvey | Method::WorkspaceWriteCharter => None,`
- head line 146 (base 146): `Method::WorkspaceCharter => None,`
- head line 150 (base 150): `Method::MemberSetRole => Some(method.name()),`
- head line 151 (base 151): `Method::MemberEvents | Method::WorkspaceSetCharter => None,`
- head line 155 (base 155): `Method::CeremonyAuthority => Some(method.name()),`
- head line 156 (base 156): `Method::AuthChallenge | Method::ClientSetStepUpKey => None,`
- head line 159 (base 159): `Method::ApprovalAsk | Method::ApprovalList | Method::ApprovalGrant | Method::ApprovalStatus | Method`
- head line 162 (base 162): `Method::ClientApproveStepUp | Method::MemberSetAccess | Method::ClientSetCap => Some(method.name()),`
- head line 164 (base 164): `Method::WorktreeGrep => None,`
- head line 166 (base 166): `Method::CrashReport => Some(method.name()),`
- head line 168 (base 168): `Method::TerminalPasteFile | Method::TerminalAttach | Method::TerminalWriter => None,`
- head line 182 (base 182): `| Method::LayoutGroupSelect => None,`
- head line 189 (base 189): `| Method::TaskMove => None,`
- head line 210 (base 210): `| Method::TerminalRename => None,`
- head line 212 (base 212): `Method::BoardThemeList => None,`
- head line 233 (base 233): `| Method::RepositoryLanding => None,`
- head line 236 (base 236): `Method::ReportGet => None,`
- head line 240 (base 240): `Method::UsageReport => None,`
- head line 244 (base 244): `Method::TaskSetWait | Method::TaskSetLine | Method::TaskWorker => None,`

Lost in `crates/client/src/ffi/rows_args.rs`:

- head line 26 (base 26): `pub(super) async fn call(session: &Session, method: &str, args: &Value) -> Result<Value, SessionErro`
- head line 27 (base 27): `let terminal = args`
- head line 28 (base 28): `.get("terminal")`
- head line 29 (base 29): `.and_then(Value::as_str)`
- head line 30 (base 30): `.and_then(|s| s.parse::<Uuid>().ok())`
- head line 31 (base 31): `.ok_or_else(|| SessionError::Protocol(format!("{method} needs a terminal")))?;`
- head line 32 (base 32): `let number = |key: &str| args.get(key).and_then(Value::as_u64);`
- head line 33 (base 33): `if method == "agent.image" {`
- head line 38 (base 38): `}`
- head line 39 (base 39): `let agent = agent_of(args);`
- head line 40 (base 40): `if method == "agent.rows" {`
- head line 41 (base 41): `let limit = number("limit").unwrap_or(0).min(u64::from(u32::MAX)) as u32;`
- head line 42 (base 42): `let page = session.agent_rows(terminal, number("before"), limit, agent).await?;`
- head line 43 (base 43): `return Ok(page_of(&page));`
- head line 44 (base 44): `}`
- head line 45 (base 45): `let wait = wait_of(args);`
- head line 46 (base 46): `let follow = session.agent_rows_follow(terminal, number("epoch").unwrap_or(0), number("afterRev").un`
- head line 47 (base 47): `Ok(changes_of(&follow))`
- head line 48 (base 48): `}`
- head line 56 (base 56): `fn agent_of(args: &Value) -> Option<&str> {`
- head line 57 (base 57): `args.get("agent").and_then(Value::as_str).filter(|a| !a.is_empty())`
- head line 58 (base 58): `}`
- head line 60 (base 60): `fn wait_of(args: &Value) -> u32 {`
- head line 61 (base 61): `args.get("waitMs").and_then(Value::as_u64).map_or(DEFAULT_WAIT_MS, |ms| ms.min(u64::from(u32::MAX)) `
- head line 62 (base 62): `}`
- head line 75 (base 75): `fn an_agent_named_asks_for_its_rows_and_none_or_empty_for_the_panes() {`
- head line 76 (base 76): `assert_eq!(agent_of(&json!({ "agent": "a1" })), Some("a1"));`
- head line 77 (base 77): `assert_eq!(agent_of(&json!({ "agent": "" })), None);`
- head line 78 (base 78): `assert_eq!(agent_of(&json!({})), None);`
- head line 79 (base 79): `}`
- head line 82 (base 82): `fn a_follow_with_no_wait_named_waits_twenty_seconds_and_zero_is_zero() {`
- head line 83 (base 83): `assert_eq!(wait_of(&json!({})), DEFAULT_WAIT_MS);`
- head line 84 (base 84): `assert_eq!(wait_of(&json!({ "waitMs": 0 })), 0);`
- head line 85 (base 85): `assert_eq!(wait_of(&json!({ "waitMs": 5 })), 5);`
- head line 86 (base 86): `}`

Lost in `crates/client/src/ffi/sealed_reply.rs`:

- head line 38 (base 38): `pub unsafe extern "C" fn farcooler_client_ceremony_seal(`
- head line 39 (base 39): `offer_json: *const c_char,`
- head line 40 (base 40): `manifest_json: *const c_char,`
- head line 41 (base 41): `held_ms: u64,`
- head line 42 (base 42): `out: *mut u8,`
- head line 43 (base 43): `capacity: usize,`
- head line 44 (base 44): `) -> usize {`
- head line 45 (base 45): `guarded(0, || {`
- head line 47 (base 47): `let Some(offer_json) = (unsafe { read_str(offer_json) }) else {`
- head line 50 (base 50): `let Some(manifest_json) = (unsafe { read_str(manifest_json) }) else {`
- head line 53 (base 53): `let answer = still_fresh(Duration::from_millis(held_ms))`
- head line 54 (base 54): `.and_then(|()| decode_offer(&offer_json))`
- head line 55 (base 55): `.and_then(|offer| {`
- head line 56 (base 56): `let manifest: Manifest = serde_json::from_str(&manifest_json)`
- head line 57 (base 57): `.map_err(|_| CeremonyError::Malformed("the reply is not a reply".into()))?;`
- head line 58 (base 58): `let (sealed, code) = seal_reply(&offer, &manifest)?;`
- head line 59 (base 59): `Ok(json!({ "sealed": sealed, "code": code }).to_string())`
- head line 60 (base 60): `});`
- head line 61 (base 61): `spill(&answer.unwrap_or_else(|e| refusal(&e)), out, capacity)`
- head line 62 (base 62): `})`
- head line 63 (base 63): `}`

Lost in `crates/client/src/ffi/step_up_args.rs`:

- head line 10 (base 10): `fn text<'a>(args: &'a Value, key: &str) -> &'a str {`
- head line 11 (base 11): `args.get(key).and_then(Value::as_str).map(str::trim).unwrap_or_default()`
- head line 12 (base 12): `}`
- head line 14 (base 14): `fn bytes(method: &str, args: &Value, key: &str) -> Result<Vec<u8>, SessionError> {`
- head line 15 (base 15): `base64::decode(text(args, key)).filter(|b| !b.is_empty()).ok_or_else(|| SessionError::Protocol(forma`
- head line 16 (base 16): `}`
- head line 21 (base 21): `pub(super) async fn call(session: &Session, method: &str, args: &Value) -> Result<Value, SessionErro`
- head line 22 (base 22): `match method {`
- head line 23 (base 23): `"step_up.begin" => begin(session, args).await,`
- head line 24 (base 24): `"step_up.finish" => finish(session, args).await,`
- head line 28 (base 28): `step_up::value_json(&session.admin_plain(method, args).await?)`
- head line 30 (base 30): `_ => propose(session, args).await,`
- head line 32 (base 32): `}`
- head line 37 (base 37): `pub(super) async fn begin(session: &Session, args: &Value) -> Result<Value, SessionError> {`
- head line 38 (base 38): `let method = text(args, "method");`
- head line 39 (base 39): `let inner = args.get("args").cloned().unwrap_or(Value::Null);`
- head line 40 (base 40): `let (token, statement) = session.step_up_begin(method, &inner, text(args, "clientId"), text(args, "h`
- head line 41 (base 41): `Ok(json!({ "token": token, "statement": base64::encode(&statement) }))`
- head line 42 (base 42): `}`
- head line 46 (base 46): `pub(super) async fn finish(session: &Session, args: &Value) -> Result<Value, SessionError> {`
- head line 48 (base 48): `let signature = bytes(METHOD, args, "signature")?;`
- head line 49 (base 49): `step_up::value_json(&session.step_up_finish(text(args, "token"), signature).await?)`
- head line 50 (base 50): `}`
- head line 55 (base 55): `pub(super) async fn propose(session: &Session, args: &Value) -> Result<Value, SessionError> {`
- head line 56 (base 56): `let key = bytes("step_up.propose", args, "publicKey")?;`
- head line 57 (base 57): `Ok(step_up::key_state_json(&session.step_up_propose_as(key, text(args, "clientId")).await?))`
- head line 58 (base 58): `}`

Lost in `crates/client/src/ffi/subscribe.rs`:

- head line 17 (base 17): `pub(super) async fn subscribe(open: &Session, events: &Arc<Mutex<EventQueue>>, generation: u64) {`
- head line 21 (base 21): `let queue = Arc::clone(events);`
- head line 22 (base 22): `let sink: crate::session::EventSink = Arc::new(move |what| {`
- head line 23 (base 23): `locked(&queue).push(event_line(&what));`
- head line 24 (base 24): `});`
- head line 26 (base 26): `match open.subscribe(sink).await {`
- head line 28 (base 28): `locked(events).opened(generation);`
- head line 33 (base 33): `locked(events).push(event_line(&crate::session::FleetEvent::Resync));`
- head line 34 (base 34): `let queue = Arc::clone(events);`
- head line 39 (base 39): `tokio::spawn(async move {`
- head line 40 (base 40): `let _ = subscription.await;`
- head line 41 (base 41): `locked(&queue).closed(generation);`
- head line 42 (base 42): `});`
- head line 48 (base 48): `}`

Lost in `crates/client/src/ffi/teammate.rs`:

- head line 45 (base 45): `pub unsafe extern "C" fn farcooler_client_ceremony_scan_teammate(`
- head line 46 (base 46): `encoded: *const c_char,`
- head line 47 (base 47): `expecting_account: *const c_char,`
- head line 48 (base 48): `directory_json: *const c_char,`
- head line 49 (base 49): `held_ms: u64,`
- head line 50 (base 50): `will_confirm_holds: bool,`
- head line 51 (base 51): `out: *mut u8,`
- head line 52 (base 52): `capacity: usize,`
- head line 53 (base 53): `) -> usize {`
- head line 54 (base 54): `guarded(0, || {`
- head line 57 (base 57): `let Some(encoded) = (unsafe { read_str(encoded) }) else {`
- head line 60 (base 60): `let account = unsafe { read_str(expecting_account) }.unwrap_or_default();`
- head line 63 (base 63): `let directory = unsafe { read_str(directory_json) }.and_then(|d| serde_json::from_str::<Value>(&d).o`
- head line 65 (base 65): `let answer = still_fresh(std::time::Duration::from_millis(held_ms))`
- head line 66 (base 66): `.and_then(|()| accept_teammate_offer(&encoded, &account, directory.as_ref(), will_confirm_holds))`
- head line 67 (base 67): `.map(|accepted| {`
- head line 68 (base 68): `json!({`
- head line 69 (base 69): `"offer": encode_offer(&accepted.offer),`
- head line 70 (base 70): `"teammate": {`
- head line 71 (base 71): `"account": accepted.teammate.account,`
- head line 72 (base 72): `"email": accepted.teammate.email,`
- head line 73 (base 73): `"team": accepted.teammate.team,`
- head line 75 (base 75): `"held": accepted.held.iter().map(|h| json!({ "team": h.team, "until": h.until })).collect::<Vec<_>>(`
- head line 78 (base 78): `});`
- head line 79 (base 79): `spill(&answer.unwrap_or_else(|e| refusal(&e)), out, capacity)`
- head line 80 (base 80): `})`
- head line 81 (base 81): `}`
- head line 91 (base 91): `pub unsafe extern "C" fn farcooler_client_ceremony_teammate_reply(`
- head line 92 (base 92): `offer_json: *const c_char,`
- head line 93 (base 93): `runners_json: *const c_char,`
- head line 94 (base 94): `granted_by: *const c_char,`
- head line 95 (base 95): `budget_bytes: usize,`
- head line 96 (base 96): `out: *mut u8,`
- head line 97 (base 97): `capacity: usize,`
- head line 98 (base 98): `) -> usize {`
- head line 99 (base 99): `guarded(0, || {`
- head line 105 (base 105): `let Some(offer_json) = (unsafe { read_str(offer_json) }) else {`
- head line 108 (base 108): `let runners_json = unsafe { read_str(runners_json) }.unwrap_or_else(|| "[]".into());`
- head line 109 (base 109): `let granted_by = unsafe { read_str(granted_by) }.map(|g| g.trim().to_string()).filter(|g| !g.is_empt`
- head line 111 (base 111): `let offer = match decode_offer(&offer_json) {`

Lost in `crates/client/src/ffi/teammate_enroll_args.rs`:

- head line 20 (base 20): `pub(super) async fn enroll(session: &Session, args: &Value) -> Result<Value, SessionError> {`
- head line 22 (base 22): `let field = |name: &str| args.get(name).and_then(Value::as_str).map(str::trim).unwrap_or_default();`
- head line 23 (base 23): `let required = |name: &str| match field(name) {`
- head line 24 (base 24): `"" => Err(SessionError::Protocol(format!("{METHOD} needs a {name}"))),`
- head line 25 (base 25): `value => Ok(value),`
- head line 26 (base 26): `};`
- head line 27 (base 27): `let scope = required("scope")?;`
- head line 28 (base 28): `if !matches!(scope, "read" | "control") {`
- head line 29 (base 29): `return Err(SessionError::Protocol("a teammate is enrolled at read or control".into()));`
- head line 30 (base 30): `}`
- head line 32 (base 32): `public_key: required("publicKey")?,`
- head line 33 (base 33): `label: field("label"),`
- head line 34 (base 34): `client_id: required("clientId")?,`
- head line 35 (base 35): `scope,`
- head line 37 (base 37): `let member = TeammateMember { handle: required("handle")?, name: required("name")?, account: require`
- head line 38 (base 38): `Ok(session.enroll_teammate(&device, &member).await.json())`
- head line 39 (base 39): `}`

Lost in `crates/client/src/files_json.rs`:

- head line 13 (base 13): `pub fn dir_json(d: &pb::WorktreeDir) -> serde_json::Value {`
- head line 14 (base 14): `json!({`
- head line 15 (base 15): `"path": d.path,`
- head line 16 (base 16): `"truncated": d.truncated,`
- head line 17 (base 17): `"entries": d.entries.iter().map(|e| json!({`
- head line 18 (base 18): `"name": e.name,`
- head line 19 (base 19): `"kind": match pb::WorktreeEntryKind::try_from(e.kind) {`
- head line 20 (base 20): `Ok(pb::WorktreeEntryKind::File) => "file",`
- head line 21 (base 21): `Ok(pb::WorktreeEntryKind::Directory) => "directory",`
- head line 22 (base 22): `Ok(pb::WorktreeEntryKind::Link) => "link",`
- head line 23 (base 23): `_ => "other",`
- head line 25 (base 25): `"size": e.size,`
- head line 26 (base 26): `"linkTarget": e.link_target,`
- head line 29 (base 29): `}`
- head line 32 (base 32): `pub fn file_json(f: &pb::WorktreeFile) -> serde_json::Value {`
- head line 33 (base 33): `json!({`
- head line 34 (base 34): `"path": f.path,`
- head line 35 (base 35): `"state": match pb::WorktreeFileState::try_from(f.state) {`
- head line 36 (base 36): `Ok(pb::WorktreeFileState::Text) => "text",`
- head line 37 (base 37): `Ok(pb::WorktreeFileState::Binary) => "binary",`
- head line 38 (base 38): `Ok(pb::WorktreeFileState::TooLarge) => "too_large",`
- head line 39 (base 39): `Ok(pb::WorktreeFileState::Link) => "link",`
- head line 40 (base 40): `_ => "unknown",`
- head line 42 (base 42): `"size": f.size,`
- head line 43 (base 43): `"text": f.text,`
- head line 44 (base 44): `"linkTarget": f.link_target,`
- head line 46 (base 46): `}`
- head line 53 (base 53): `fn every_kind_and_state_is_a_word() {`
- head line 54 (base 54): `let d = pb::WorktreeDir {`
- head line 55 (base 55): `path: "src".into(),`
- head line 56 (base 56): `truncated: true,`
- head line 57 (base 57): `entries: vec![`
- head line 58 (base 58): `pb::WorktreeDirEntry { name: "a".into(), kind: pb::WorktreeEntryKind::Directory as i32, ..Default::d`
- head line 59 (base 59): `pb::WorktreeDirEntry { name: "b".into(), kind: pb::WorktreeEntryKind::File as i32, size: 3, ..Defaul`
- head line 60 (base 60): `pb::WorktreeDirEntry {`
- head line 61 (base 61): `name: "c".into(), kind: pb::WorktreeEntryKind::Link as i32, link_target: "../x".into(), ..Default::d`
- head line 62 (base 62): `},`
- head line 63 (base 63): `pb::WorktreeDirEntry { name: "d".into(), kind: 99, ..Default::default() },`
- head line 64 (base 64): `],`
- head line 65 (base 65): `};`

Lost in `crates/client/src/glacier_board.rs`:

- head line 47 (base 47): `pub fn reads() -> Value {`
- head line 48 (base 48): `json!({`
- head line 49 (base 49): `"first": [`
- head line 50 (base 50): `{ "status": "needs_decision" }, { "status": "in_progress" }, { "status": "in_review" }, { "status": `
- head line 51 (base 51): `{ "status": "done", "pageSize": 50 },`
- head line 53 (base 53): `"tabs": {`
- head line 54 (base 54): `"backlog": [{ "status": "backlog", "pageSize": 100 }],`
- head line 55 (base 55): `"done": [{ "status": "done", "pageSize": 100 }, { "status": "cancelled", "pageSize": 100 }],`
- head line 58 (base 58): `}`
- head line 61 (base 61): `pub fn groups() -> Vec<Value> {`
- head line 62 (base 62): `GROUPS.iter().enumerate().map(|(order, (id, title, tab, tab_title))| {`
- head line 63 (base 63): `crate::glacier_shell::entity(json!({ "id": id, "title": title, "tab": tab, "tabTitle": tab_title, "o`
- head line 64 (base 64): `}).collect()`
- head line 65 (base 65): `}`
- head line 70 (base 70): `fn group_of(status: &str, since: i64, today: i64) -> Option<&'static str> {`
- head line 71 (base 71): `Some(match status {`
- head line 72 (base 72): `"needs_decision" => "needs",`
- head line 73 (base 73): `"in_progress" | "in_review" => "progress",`
- head line 74 (base 74): `"todo" => "next",`
- head line 75 (base 75): `"backlog" => "backlog",`
- head line 76 (base 76): `"done" if since >= today => "landed",`
- head line 77 (base 77): `"done" => "done",`
- head line 78 (base 78): `"cancelled" => "cancelled",`
- head line 79 (base 79): `_ => return None,`
- head line 81 (base 81): `}`
- head line 84 (base 84): `fn glyph_of(status: &str) -> (&'static str, &'static str) {`
- head line 85 (base 85): `match status {`
- head line 86 (base 86): `"needs_decision" => ("ask", "Needs you"),`
- head line 87 (base 87): `"in_progress" => ("run", "In progress"),`
- head line 88 (base 88): `"in_review" => ("run", "In review"),`
- head line 89 (base 89): `"done" => ("done", "Landed"),`
- head line 90 (base 90): `"cancelled" => ("fail", "Canceled"),`
- head line 91 (base 91): `"backlog" => ("todo", "Backlog"),`
- head line 92 (base 92): `_ => ("todo", "Up next"),`
- head line 94 (base 94): `}`
- head line 97 (base 97): `fn agent_name(agent: &str) -> Option<&'static str> {`
- head line 98 (base 98): `match agent {`
- head line 99 (base 99): `"claude" => Some("Claude"),`
- head line 100 (base 100): `"codex" => Some("Codex"),`
- head line 102 (base 102): `_ => None,`

Lost in `crates/client/src/glacier_shell.rs`:

- head line 67 (base 67): `fn version(text: &str) -> u64 {`
- head line 68 (base 68): `let mut hash: u32 = 0x811c_9dc5;`
- head line 69 (base 69): `for byte in text.bytes() {`
- head line 70 (base 70): `hash ^= u32::from(byte);`
- head line 71 (base 71): `hash = hash.wrapping_mul(0x0100_0193);`
- head line 73 (base 73): `u64::from(hash)`
- head line 74 (base 74): `}`
- head line 78 (base 78): `pub(crate) fn entity(mut value: Value) -> Value {`
- head line 79 (base 79): `let v = version(&value.to_string());`
- head line 80 (base 80): `value["v"] = json!(v);`
- head line 81 (base 81): `value`
- head line 82 (base 82): `}`
- head line 93 (base 93): `pub fn agents(request: &Value) -> Value {`
- head line 94 (base 94): `let workspace = request["workspace"].as_str();`
- head line 95 (base 95): `let empty = Vec::new();`
- head line 96 (base 96): `let terminals = request["terminals"].as_array().unwrap_or(&empty);`
- head line 97 (base 97): `let items = request["needs"]["items"].as_array().unwrap_or(&empty);`
- head line 98 (base 98): `let asking = |terminal: &str| items.iter().any(|i| i["terminal"]["id"].as_str() == Some(terminal));`
- head line 99 (base 99): `let ticket_of = |terminal: &str| {`
- head line 100 (base 100): `items.iter().find(|i| i["terminal"]["id"].as_str() == Some(terminal)).and_then(|i| i["task"]["key"].`
- head line 101 (base 101): `};`
- head line 102 (base 102): `let mut rows = Vec::new();`
- head line 103 (base 103): `let mut seated = false;`
- head line 104 (base 104): `for (place, terminal) in terminals.iter().enumerate() {`
- head line 105 (base 105): `let id = terminal["id"].as_str().unwrap_or_default();`
- head line 106 (base 106): `let here = terminal["workspace"].as_str();`
- head line 107 (base 107): `if id.is_empty() || (here.is_some() && workspace.is_some() && here != workspace) { continue }`
- head line 108 (base 108): `let state = terminal["state"].as_str().unwrap_or("unknown");`
- head line 109 (base 109): `if !matches!(state, "running" | "starting") { continue }`
- head line 110 (base 110): `let orchestrator = terminal["orchestrator"].as_bool().unwrap_or(false);`
- head line 111 (base 111): `if orchestrator && std::mem::replace(&mut seated, true) { continue }`
- head line 112 (base 112): `let agent = terminal["agent"].as_bool().unwrap_or(false);`
- head line 116 (base 116): `let calm = "run";`
- head line 117 (base 117): `let glyph = if asking(id) { "ask" } else { calm };`
- head line 118 (base 118): `let title = terminal["title"].as_str().unwrap_or_default();`
- head line 119 (base 119): `let (label, rank) = if orchestrator {`
- head line 120 (base 120): `("Orchestrator", 0)`
- head line 122 (base 122): `(title, (if agent { 1 } else { 1_000 }) + place as u64)`
- head line 124 (base 124): `let mut row = json!({`
- head line 125 (base 125): `"id": id, "terminal": id, "label": label, "glyph": glyph, "rank": rank,`

Lost in `crates/client/src/glacier_thread.rs`:

- head line 54 (base 54): `fn after(page: &Value) -> String {`
- head line 55 (base 55): `format!("{}:{}", page["epoch"].as_u64().unwrap_or(0), page["rev"].as_u64().unwrap_or(0))`
- head line 56 (base 56): `}`
- head line 61 (base 61): `pub fn page(page: &Value, thread: &str) -> Value {`
- head line 62 (base 62): `let empty = Vec::new();`
- head line 63 (base 63): `let rows = page["rows"].as_array().unwrap_or(&empty);`
- head line 64 (base 64): `let put: Vec<Value> = rows.iter().filter_map(|row| entity(row, thread)).collect();`
- head line 65 (base 65): `let oldest = rows.iter().filter_map(|row| row["ord"].as_u64()).min();`
- head line 66 (base 66): `let more = match (page["moreBefore"].as_bool().unwrap_or(false), oldest) {`
- head line 67 (base 67): `(true, Some(ord)) => json!(ord.to_string()),`
- head line 68 (base 68): `_ => Value::Null,`
- head line 70 (base 70): `json!({ "changes": { "row": { "put": put } }, "more": more, "after": after(page) })`
- head line 71 (base 71): `}`
- head line 76 (base 76): `pub fn follow(answer: &Value, thread: &str, epoch: u64) -> Value {`
- head line 77 (base 77): `if answer["reset"].as_bool().unwrap_or(false) || answer["epoch"].as_u64() != Some(epoch) {`
- head line 78 (base 78): `return Value::Null;`
- head line 79 (base 79): `}`
- head line 80 (base 80): `let mut put = Vec::new();`
- head line 81 (base 81): `let mut drop = Vec::new();`
- head line 82 (base 82): `for change in answer["changes"].as_array().map(Vec::as_slice).unwrap_or_default() {`
- head line 83 (base 83): `let id = change["id"].as_str().unwrap_or_default();`
- head line 84 (base 84): `if change["kind"].as_str() == Some("remove") {`
- head line 85 (base 85): `drop.push(json!(id));`
- head line 86 (base 86): `continue;`
- head line 87 (base 87): `}`
- head line 88 (base 88): `match entity(&change["row"], thread) {`
- head line 89 (base 89): `Some(row) => put.push(row),`
- head line 92 (base 92): `None if !id.is_empty() => drop.push(json!(id)),`
- head line 96 (base 96): `json!({ "changes": { "row": { "put": put, "drop": drop } }, "after": after(answer) })`
- head line 97 (base 97): `}`
- head line 100 (base 100): `fn entity(row: &Value, thread: &str) -> Option<Value> {`
- head line 101 (base 101): `let id = row["id"].as_str()?;`
- head line 102 (base 102): `let ord = row["ord"].as_u64()?;`
- head line 103 (base 103): `let (name, body) = row["kind"].as_object()?.iter().next()?;`
- head line 104 (base 104): `let text = |key: &str| body[key].as_str().unwrap_or_default().to_string();`
- head line 105 (base 105): `let (kind, words, extra) = match name.as_str() {`
- head line 107 (base 107): `let typed = matches!(body["origin"].as_str(), Some("Typed" | "Queued"));`
- head line 108 (base 108): `let nobody = body["notice"].as_bool().unwrap_or(false) || !body["harness"].is_null();`
- head line 109 (base 109): `let working = body["outcome"].is_null() && body["activity"].as_str() == Some("Busy");`
- head line 110 (base 110): `let kind = if typed && !nobody { "turn" } else { "notice" };`

Lost in `crates/client/src/members_json.rs`:

- head line 32 (base 32): `pub fn members_json(list: &pb::MemberList) -> Value {`
- head line 33 (base 33): `let id = |b: &[u8]| uuid::Uuid::from_slice(b).map(|u| u.to_string()).unwrap_or_default();`
- head line 34 (base 34): `let members: Vec<Value> = list`
- head line 35 (base 35): `.members`
- head line 36 (base 36): `.iter()`
- head line 37 (base 37): `.map(|m| {`
- head line 38 (base 38): `let panes: Vec<Value> = m`
- head line 39 (base 39): `.rep_terminal_ids`
- head line 40 (base 40): `.iter()`
- head line 41 (base 41): `.enumerate()`
- head line 42 (base 42): `.map(|(i, t)| json!({ "terminal": id(t), "workspace": m.rep_workspace_ids.get(i).map(|w| id(w)).unwr`
- head line 44 (base 44): `let mut member = json!({`
- head line 45 (base 45): `"handle": m.handle, "name": m.name, "devices": m.client_ids, "reps": m.rep_terminal_ids.len(),`
- head line 46 (base 46): `"rep_panes": panes, "account": m.account, "email": m.email, "role": m.role,`
- head line 47 (base 47): `"access": m.access,`
- head line 49 (base 49): `if let Some(login) = &m.claude_login {`
- head line 50 (base 50): `member["claude_login"] = claude_login_json(login);`
- head line 52 (base 52): `member`
- head line 53 (base 53): `})`
- head line 55 (base 55): `let mut answer = json!({ "members": members, "claude_account": list.claude_account, "you": list.you `
- head line 56 (base 56): `if !list.device_access.is_empty() {`
- head line 57 (base 57): `answer["device_access"] = Value::Array(list.device_access.iter().map(device_access_json).collect());`
- head line 58 (base 58): `}`
- head line 59 (base 59): `if let Some(own) = &list.own_logins {`
- head line 60 (base 60): `answer["own_logins"] = json!({ "claude": own.claude, "codex": own.codex, "cursor": own.cursor, "may_`
- head line 61 (base 61): `}`
- head line 62 (base 62): `if let Some(removed) = &list.removed {`
- head line 63 (base 63): `answer["removed"] = removal_json(removed);`
- head line 64 (base 64): `}`
- head line 65 (base 65): `answer`
- head line 66 (base 66): `}`
- head line 73 (base 73): `pub fn device_access_json(d: &pb::DeviceAccess) -> Value {`
- head line 74 (base 74): `json!({`
- head line 75 (base 75): `"client_id": d.client_id, "person": d.person, "access": d.access, "cap": d.cap, "check": d.check,`
- head line 76 (base 76): `"step_up": d.step_up, "step_up_code": d.step_up_code, "step_up_at": d.step_up_at, "step_up_vouched":`
- head line 77 (base 77): `"paired_at": d.paired_at, "paired_via": d.paired_via, "paired_by": d.paired_by, "model": d.model,`
- head line 79 (base 79): `}`
- head line 84 (base 84): `pub fn claude_login_json(login: &pb::MemberClaudeLogin) -> Value {`
- head line 85 (base 85): `let state = match pb::ClaudeLoginState::try_from(login.state) {`
- head line 86 (base 86): `Ok(pb::ClaudeLoginState::SignedIn) => "signed_in",`

Lost in `crates/client/src/needs_you_json.rs`:

- head line 24 (base 24): `pub fn needs_you_json(list: &pb::NeedsYouList) -> serde_json::Value {`
- head line 25 (base 25): `json!({ "items": list.items.iter().map(item_json).collect::<Vec<_>>() })`
- head line 26 (base 26): `}`
- head line 33 (base 33): `pub fn item_json(item: &pb::NeedsYouItem) -> serde_json::Value {`
- head line 34 (base 34): `json!({`
- head line 35 (base 35): `"id": item.id,`
- head line 36 (base 36): `"kind": kind_word(item.kind),`
- head line 37 (base 37): `"also": item.also.iter().map(|k| kind_word(*k)).collect::<Vec<_>>(),`
- head line 40 (base 40): `"rank": item.rank,`
- head line 42 (base 42): `"since": item.since.as_ref().map(|t| t.seconds * 1000 + i64::from(t.nanos) / 1_000_000),`
- head line 44 (base 44): `"workspace_id": some_uuid(Some(&item.workspace_id)).map(|u| u.to_string()),`
- head line 45 (base 45): `"workspace_name": item.workspace_name,`
- head line 46 (base 46): `"repository_id": some_uuid(Some(&item.repository_id)).map(|u| u.to_string()),`
- head line 47 (base 47): `"task": item.task.as_ref().map(task_ref_json),`
- head line 48 (base 48): `"terminal": item.terminal.as_ref().map(|t| json!({`
- head line 49 (base 49): `"id": uuid_of(&t.id).to_string(),`
- head line 50 (base 50): `"worktree_id": some_uuid(Some(&t.worktree_id)).map(|u| u.to_string()),`
- head line 53 (base 53): `"label": t.label,`
- head line 54 (base 54): `"role": role_word(t.role),`
- head line 55 (base 55): `"pane_mode": pane_mode_label(t.pane_mode),`
- head line 57 (base 57): `"worktree": item.worktree.as_ref().map(|w| json!({`
- head line 58 (base 58): `"id": uuid_of(&w.id).to_string(),`
- head line 59 (base 59): `"name": w.name,`
- head line 60 (base 60): `"branch": w.branch,`
- head line 61 (base 61): `"insertions": w.insertions,`
- head line 62 (base 62): `"deletions": w.deletions,`
- head line 64 (base 64): `"question": item.question,`
- head line 65 (base 65): `"detail": item.detail,`
- head line 67 (base 67): `"ask_id": item.ask_id,`
- head line 69 (base 69): `"link": item.link,`
- head line 70 (base 70): `"actions": item.actions.iter().map(|a| json!({`
- head line 71 (base 71): `"id": a.id,`
- head line 72 (base 72): `"title": a.title,`
- head line 73 (base 73): `"destructive": a.destructive,`
- head line 74 (base 74): `"primary": a.primary,`
- head line 79 (base 79): `"concern": item.concern.as_ref().map(|c| json!({`
- head line 80 (base 80): `"handle": c.handle,`
- head line 81 (base 81): `"name": c.name,`
- head line 82 (base 82): `"yours": c.yours,`
- head line 85 (base 85): `}`

Lost in `crates/client/src/needs_you_view.rs`:

- head line 57 (base 57): `fn known(kind: &str) -> bool {`
- head line 58 (base 58): `matches!(kind, "ask" | "blocked" | "decision" | "review" | "pr_review" | "pr_thread" | "claude_login`
- head line 59 (base 59): `}`
- head line 61 (base 61): `pub fn aggregate(runners: Vec<RunnerInput>) -> Result<NeedsYouAggregateView, InvalidInput> {`
- head line 62 (base 62): `let mut runner_counts = BTreeMap::new();`
- head line 63 (base 63): `let mut items = Vec::new();`
- head line 64 (base 64): `for runner in runners {`
- head line 65 (base 65): `if runner_counts.insert(runner.runner_id.clone(), 0).is_some() { return Err(InvalidInput::DuplicateR`
- head line 66 (base 66): `let mut ids = BTreeSet::new();`
- head line 67 (base 67): `for item in runner.items {`
- head line 68 (base 68): `let id = item["id"].as_str().ok_or(InvalidInput::Invalid)?.to_owned();`
- head line 69 (base 69): `let kind = item["kind"].as_str().ok_or(InvalidInput::Invalid)?.to_owned();`
- head line 70 (base 70): `let rank = item["rank"].as_u64().filter(|n| *n <= u32::MAX as u64).ok_or(InvalidInput::Invalid)?;`
- head line 71 (base 71): `if !ids.insert(id.clone()) { return Err(InvalidInput::DuplicateItem); }`
- head line 72 (base 72): `for field in ["workspace_id", "repository_id"] {`
- head line 73 (base 73): `if let Some(value) = item.get(field) {`
- head line 74 (base 74): `if !value.is_null() && !value.is_string() { return Err(InvalidInput::Invalid); }`
- head line 75 (base 75): `}`
- head line 77 (base 77): `if let Some(concern) = item.get("concern").filter(|v| !v.is_null()) {`
- head line 78 (base 78): `if concern["yours"].as_bool().is_none() { return Err(InvalidInput::Invalid); }`
- head line 79 (base 79): `}`
- head line 80 (base 80): `items.push((!known(&kind), rank, runner.runner_id.clone(), id, kind, item));`
- head line 83 (base 83): `items.sort_by(|a, b| (&a.0, &a.1, &a.2, &a.3).cmp(&(&b.0, &b.1, &b.2, &b.3)));`
- head line 84 (base 84): `let mut seen = BTreeSet::new();`
- head line 85 (base 85): `let mut view = NeedsYouAggregateView { schema: 1, rows: vec![], yours: vec![], others: vec![], split`
- head line 86 (base 86): `counted_total: 0, runner_counts: vec![], workspace_counts: vec![], unclaimed_counts: vec![] };`
- head line 87 (base 87): `let mut workspaces = BTreeMap::new();`
- head line 88 (base 88): `let mut unclaimed = BTreeMap::new();`
- head line 89 (base 89): `for (_, _, runner, id, kind, item) in items {`
- head line 90 (base 90): `if kind == "pr_review" && !seen.insert(id.clone()) { continue; }`
- head line 91 (base 91): `let key = NeedsYouRowKey { runner_id: runner.clone(), item_id: id };`
- head line 92 (base 92): `let others = item["concern"]["yours"].as_bool() == Some(false);`
- head line 93 (base 93): `let counted = kind != "fyi";`
- head line 94 (base 94): `if others { view.others.push(key.clone()); } else { view.yours.push(key.clone()); }`
- head line 95 (base 95): `if counted {`
- head line 96 (base 96): `view.counted_total += 1;`
- head line 97 (base 97): `*runner_counts.get_mut(&runner).expect("input runner") += 1;`
- head line 98 (base 98): `if let Some(workspace) = item["workspace_id"].as_str() {`
- head line 99 (base 99): `*workspaces.entry((runner.clone(), workspace.to_owned())).or_insert(0) += 1;`
- head line 100 (base 100): `} else if let Some(repository) = item["repository_id"].as_str() {`

Lost in `crates/client/src/plan_json.rs`:

- head line 19 (base 19): `pub fn workflow_request(workspace: uuid::Uuid) -> pb::Request {`
- head line 20 (base 20): `workflow_request_for(workspace, &Action::Get)`
- head line 21 (base 21): `}`
- head line 23 (base 23): `fn workflow_request_for(workspace: uuid::Uuid, action: &Action) -> pb::Request {`
- head line 25 (base 25): `let mut request = farcooler_transport::request(action.method());`
- head line 26 (base 26): `request.target_resource_id = Some(bytes::Bytes::copy_from_slice(workspace.as_bytes()));`
- head line 27 (base 27): `request.required_capabilities = vec![capability::WORKFLOW_COMMANDS.into()];`
- head line 28 (base 28): `request.payload = Some(pb::request::Payload::WorkflowCommand(pb::WorkflowCommand {`
- head line 29 (base 29): `schema: 1,`
- head line 30 (base 30): `json: serde_json::to_string(action).expect("closed action"),`
- head line 31 (base 31): `}));`
- head line 32 (base 32): `request`
- head line 33 (base 33): `}`
- head line 43 (base 43): `pub fn new(workspace: uuid::Uuid) -> Self {`
- head line 44 (base 44): `Self { workspace, next: None, state: None }`
- head line 45 (base 45): `}`
- head line 47 (base 47): `pub fn request(&self) -> pb::Request {`
- head line 48 (base 48): `let mut request = workflow_request(self.workspace);`
- head line 49 (base 49): `request.accepts.push(farcooler_protocol::accepts::WORKFLOW_PLAN.into());`
- head line 50 (base 50): `request.accepts.extend(self.next.iter().cloned());`
- head line 51 (base 51): `request`
- head line 52 (base 52): `}`
- head line 54 (base 54): `pub fn push(&mut self, reply: pb::result::Value) -> Result<Option<Value>, SessionError> {`
- head line 55 (base 55): `let mut page = workflow_reply(reply)?;`
- head line 56 (base 56): `let next = page.as_object_mut().and_then(|fields| fields.remove("plan_next"));`
- head line 57 (base 57): `self.next = next.map(|next| {`
- head line 63 (base 63): `if let Some(raw) = &mut self.state {`
- head line 72 (base 72): `self.state = Some(page);`
- head line 74 (base 74): `Ok(if self.next.is_none() { self.state.take() } else { None })`
- head line 75 (base 75): `}`
- head line 89 (base 89): `pub(crate) fn workflow_reply(reply: pb::result::Value) -> Result<Value, SessionError> {`
- head line 90 (base 90): `match reply {`
- head line 91 (base 91): `pb::result::Value::WorkflowReply(reply) if reply.schema == 1 =>`
- head line 92 (base 92): `serde_json::from_str(&reply.json).map_err(|e| SessionError::Protocol(e.to_string())),`
- head line 95 (base 95): `}`
- head line 106 (base 106): `pub async fn read_workflow(`
- head line 107 (base 107): `workspace: uuid::Uuid,`
- head line 108 (base 108): `call: impl AsyncFnMut(pb::Request) -> Result<pb::result::Value, SessionError>,`
- head line 109 (base 109): `) -> Result<Value, SessionError> {`
- head line 110 (base 110): `read_workflow_view(workspace, None, call).await`

Lost in `crates/client/src/plan_pages.rs`:

- head line 20 (base 20): `pub fn overview(workspace_id: Bytes) -> Self {`
- head line 21 (base 21): `Self {`
- head line 22 (base 22): `workspace_id,`
- head line 23 (base 23): `detail: None,`
- head line 24 (base 24): `offset: 0,`
- head line 25 (base 25): `restarted: false,`
- head line 26 (base 26): `plan: pb::Plan::default(),`
- head line 27 (base 27): `row: Vec::new(),`
- head line 28 (base 28): `}`
- head line 29 (base 29): `}`
- head line 38 (base 38): `pub fn request(&self) -> pb::PlanGetRequest {`
- head line 39 (base 39): `let detail = self.detail.as_ref().map(|query| pb::PlanDetailRead { offset: self.offset, ..query.clon`
- head line 40 (base 40): `pb::PlanGetRequest {`
- head line 41 (base 41): `workspace_id: self.workspace_id.clone(),`
- head line 42 (base 42): `include_closed: detail.is_some(),`
- head line 43 (base 43): `overview_offset: detail.is_none().then_some(self.offset),`
- head line 44 (base 44): `detail,`
- head line 45 (base 45): `since_revision: None,`
- head line 46 (base 46): `}`
- head line 47 (base 47): `}`
- head line 51 (base 51): `pub fn push(&mut self, mut page: pb::Plan) -> Result<Option<pb::Plan>, SessionError> {`
- head line 52 (base 52): `if self.offset != 0 && self.plan.page_revision != page.page_revision {`
- head line 61 (base 61): `}`
- head line 62 (base 62): `let next = page.next_offset.take();`
- head line 63 (base 63): `if let Some(chunk) = page.row_chunk.take() {`
- head line 70 (base 70): `} else if !self.row.is_empty() {`
- head line 72 (base 72): `}`
- head line 73 (base 73): `let themes = std::mem::take(&mut page.themes);`
- head line 74 (base 74): `if self.offset == 0 {`
- head line 75 (base 75): `self.plan = page;`
- head line 90 (base 90): `for fragment in themes {`
- head line 91 (base 91): `if let Some(theme) = self.plan.themes.last_mut()`
- head line 97 (base 97): `self.plan.themes.push(fragment);`
- head line 100 (base 100): `if let Some(next) = next {`
- head line 106 (base 106): `}`
- head line 107 (base 107): `if !self.row.is_empty() {`
- head line 109 (base 109): `}`
- head line 110 (base 110): `self.plan.page_revision = None;`
- head line 111 (base 111): `Ok(Some(std::mem::take(&mut self.plan)))`
- head line 112 (base 112): `}`

Lost in `crates/client/src/plan_view.rs`:

- head line 480 (base 480): `pub fn view(plan: &input::Plan, context: &input::Context, workflow: Option<&Presentation>) -> PlanVi`
- head line 485 (base 485): `let mut presented = plan.clone();`
- head line 486 (base 486): `presented.landings.retain(|l| l.number == 0);`
- head line 487 (base 487): `for line in &mut presented.lines {`
- head line 488 (base 488): `line.landing = None;`
- head line 490 (base 490): `build::build(&presented, context, workflow.or(plan.workflow.as_ref()))`
- head line 491 (base 491): `}`
- head line 495 (base 495): `pub fn json(request: &str) -> String {`
- head line 496 (base 496): `if let Ok(value) = serde_json::from_str::<serde_json::Value>(request) {`
- head line 497 (base 497): `if value.get("task_board").is_some() {`
- head line 501 (base 501): `}`
- head line 502 (base 502): `if value.get("needs_you").is_some() || value.get("answer_refusal").is_some() {`
- head line 503 (base 503): `return crate::needs_you_view::json(request);`
- head line 504 (base 504): `}`
- head line 505 (base 505): `}`
- head line 506 (base 506): `if let Ok(asked) = serde_json::from_str::<ConversationRequest>(request) {`
- head line 507 (base 507): `let words = (asked.schema == SCHEMA).then(|| crate::conversation_words::words(asked.conversation.sty`
- head line 508 (base 508): `let error = words.is_none().then_some("invalid");`
- head line 509 (base 509): `return serde_json::json!({ "schema": SCHEMA, "conversation": words, "error": error }).to_string();`
- head line 510 (base 510): `}`
- head line 511 (base 511): `if let Ok(asked) = serde_json::from_str::<SpanAsked>(request) {`
- head line 512 (base 512): `let span = (asked.schema == SCHEMA).then(|| farcooler_core::session_log::projector::words::short(ask`
- head line 513 (base 513): `let error = span.is_none().then_some("invalid");`
- head line 514 (base 514): `return serde_json::json!({ "schema": SCHEMA, "span": span, "error": error }).to_string();`
- head line 515 (base 515): `}`
- head line 516 (base 516): `if let Ok(asked) = serde_json::from_str::<UsageRequest>(request) {`
- head line 517 (base 517): `let error = (asked.schema != SCHEMA).then_some("invalid");`
- head line 518 (base 518): `let shown = error.is_none().then(|| crate::usage_json::Shown { said: crate::usage_json::said(&asked.`
- head line 519 (base 519): `return serde_json::json!({ "schema": SCHEMA, "usage": shown, "error": error }).to_string();`
- head line 520 (base 520): `}`
- head line 521 (base 521): `if let Ok(asked) = serde_json::from_str::<WordsRequest>(request) {`
- head line 522 (base 522): `let words = (asked.schema == SCHEMA).then(|| words::Words::new(asked.words.style));`
- head line 523 (base 523): `let error = words.is_none().then_some("invalid");`
- head line 524 (base 524): `return serde_json::to_string(&Response { schema: SCHEMA, view: None, words, error }).expect("plan vi`
- head line 525 (base 525): `}`
- head line 526 (base 526): `if let Ok(asked) = serde_json::from_str::<EngineWordsRequest>(request) {`
- head line 530 (base 530): `}`
- head line 531 (base 531): `let parsed = (request.len() <= 8 * 1024 * 1024)`
- head line 532 (base 532): `.then(|| serde_json::from_str::<serde_json::Value>(request).ok())`
- head line 534 (base 534): `.and_then(|mut value| {`

Lost in `crates/client/src/plan_view/build.rs`:

- head line 44 (base 44): `pub(super) fn wire<T: serde::de::DeserializeOwned>(word: &str) -> Option<T> {`
- head line 45 (base 45): `serde_json::from_value(word.into()).ok()`
- head line 46 (base 46): `}`
- head line 49 (base 49): `fn of(word: &str) -> Stage {`
- head line 50 (base 50): `wire(word).unwrap_or(Stage::Unknown)`
- head line 51 (base 51): `}`
- head line 54 (base 54): `pub(super) fn is_live(self) -> bool {`
- head line 55 (base 55): `self != Stage::Landed && self != Stage::Dropped`
- head line 56 (base 56): `}`
- head line 58 (base 58): `fn word(self, style: Style) -> String {`
- head line 59 (base 59): `style.label(match self {`
- head line 60 (base 60): `Stage::Waiting => "waiting",`
- head line 61 (base 61): `Stage::Building => "building",`
- head line 62 (base 62): `Stage::Reviewing => "in review",`
- head line 63 (base 63): `Stage::NeedsYou => "needs you",`
- head line 64 (base 64): `Stage::Landing => "landing",`
- head line 65 (base 65): `Stage::Landed => "landed",`
- head line 66 (base 66): `Stage::Dropped => "dropped",`
- head line 67 (base 67): `Stage::Unknown => "unknown",`
- head line 69 (base 69): `}`
- head line 71 (base 71): `fn mark(self) -> Mark {`
- head line 72 (base 72): `match self {`
- head line 73 (base 73): `Stage::Waiting => Mark::Waiting,`
- head line 74 (base 74): `Stage::Building => Mark::Building,`
- head line 75 (base 75): `Stage::Reviewing => Mark::Reviewing,`
- head line 76 (base 76): `Stage::NeedsYou => Mark::NeedsYou,`
- head line 77 (base 77): `Stage::Landing => Mark::Landing,`
- head line 78 (base 78): `Stage::Landed => Mark::Landed,`
- head line 82 (base 82): `}`
- head line 101 (base 101): `fn of(word: &str) -> Option<Status> {`
- head line 102 (base 102): `wire(&word.chars().filter(|c| *c != ' ' && *c != '_').collect::<String>().to_lowercase())`
- head line 103 (base 103): `}`
- head line 106 (base 106): `fn glyph(self) -> Glyph {`
- head line 107 (base 107): `match self {`
- head line 108 (base 108): `Status::Done => Glyph::Done,`
- head line 109 (base 109): `Status::InProgress | Status::InReview => Glyph::InProgress,`
- head line 110 (base 110): `_ => Glyph::NotStarted,`
- head line 112 (base 112): `}`
- head line 136 (base 136): `pub(super) fn of(word: &str) -> LandingPhase {`
- head line 137 (base 137): `wire(word).unwrap_or(LandingPhase::Unknown)`

Lost in `crates/client/src/plan_view/build/ticket_detail.rs`:

- head line 79 (base 79): `fn detail(&self, line: &Line) -> TicketDetail {`
- head line 80 (base 80): `let shown = self.shown_stage(line);`
- head line 82 (base 82): `id: line.task.clone(),`
- head line 83 (base 83): `status: self.status(line, true),`
- head line 84 (base 84): `status_beside_stage: self.status(line, shown.is_none()),`
- head line 85 (base 85): `stage: shown.and_then(|s| {`
- head line 86 (base 86): `let words = pr_words(s, self.style)?;`
- head line 87 (base 87): `let attention = pr_needs_attention(s);`
- head line 88 (base 88): `let full = pr_full_words(s, self.style).unwrap_or_else(|| words.clone());`
- head line 89 (base 89): `let row = if attention { words.clone() } else { full.clone() };`
- head line 90 (base 90): `Some(DetailStage { words, full, row, detail: pr_detail(s), attention })`
- head line 91 (base 91): `}),`
- head line 92 (base 92): `stale: self.stale(line),`
- head line 94 (base 94): `}`
- head line 98 (base 98): `fn last_moved(&self, theme: &Theme) -> i64 {`
- head line 99 (base 99): `let tasks: BTreeSet<&str> = theme.cards.iter().map(|c| c.task.as_str()).collect();`
- head line 100 (base 100): `let mut at = theme.story_at.max(theme.last_moved_at.unwrap_or(0));`
- head line 101 (base 101): `for task in &tasks {`
- head line 102 (base 102): `at = at.max(self.context.activity.get(*task).copied().unwrap_or(0));`
- head line 104 (base 104): `for line in &self.plan.lines {`
- head line 105 (base 105): `if self.stage(line) != Stage::Dropped && tasks.contains(line.task.as_str()) {`
- head line 106 (base 106): `at = at.max(line.stage_since);`
- head line 107 (base 107): `}`
- head line 109 (base 109): `for ruling in self.plan.rulings.iter().filter(|r| r.theme_id.as_deref() == Some(theme.id.as_str())) `
- head line 110 (base 110): `at = at.max(ruling.created_at).max(ruling.settled_at.unwrap_or(0));`
- head line 112 (base 112): `at`
- head line 113 (base 113): `}`
- head line 116 (base 116): `fn track(&self, theme: &Theme) -> TrackKind {`
- head line 117 (base 117): `match theme.state.as_str() {`
- head line 118 (base 118): `"paused" => return TrackKind::Paused,`
- head line 119 (base 119): `"done" => return TrackKind::Done,`
- head line 120 (base 120): `_ => {}`
- head line 122 (base 122): `if theme.budget_tokens.is_some_and(|b| theme.spend.total() > b) {`
- head line 123 (base 123): `return TrackKind::OverBudget;`
- head line 124 (base 124): `}`
- head line 125 (base 125): `let tasks: BTreeSet<&str> = theme.cards.iter().map(|c| c.task.as_str()).collect();`
- head line 126 (base 126): `let mine: Vec<&Line> = self.plan.lines.iter().filter(|l| tasks.contains(l.task.as_str())).collect();`
- head line 128 (base 128): `mine.iter().copied().filter(|l| self.stage(l).is_live() && self.stage(l) != Stage::Waiting).collect(`
- head line 130 (base 130): `if !working.is_empty() {`
- head line 131 (base 131): `return if working.iter().all(|l| l.stale) { TrackKind::Stuck } else { TrackKind::Moving };`

Lost in `crates/client/src/plan_view/column.rs`:

- head line 96 (base 96): `pub(super) fn title(self) -> &'static str {`
- head line 97 (base 97): `match self {`
- head line 98 (base 98): `PipeStage::Stuck => "Needs You",`
- head line 99 (base 99): `PipeStage::Building => "Building",`
- head line 100 (base 100): `PipeStage::Reviewing => "Reviewing",`
- head line 101 (base 101): `PipeStage::Landing => "Landing",`
- head line 103 (base 103): `}`
- head line 119 (base 119): `fn of(wire: &str) -> Role {`
- head line 120 (base 120): `super::build::wire(wire).unwrap_or(Role::Agent)`
- head line 121 (base 121): `}`
- head line 124 (base 124): `fn word(self) -> String {`
- head line 125 (base 125): `format!("{self:?}")`
- head line 126 (base 126): `}`
- head line 268 (base 268): `pub(super) fn column(r: &Reader) -> Column {`
- head line 269 (base 269): `let plan = r.plan;`
- head line 270 (base 270): `let (pipeline, roster) = pipeline(r);`
- head line 271 (base 271): `let moving: BTreeSet<&str> = pipeline`
- head line 272 (base 272): `.iter()`
- head line 273 (base 273): `.flat_map(|g| g.assigned.iter().chain(&g.unattended))`
- head line 274 (base 274): `.map(|t| t.task.as_str())`
- head line 276 (base 276): `let (initiatives, quiet) = initiatives(r, &moving);`
- head line 277 (base 277): `let waiting = waiting(r);`
- head line 278 (base 278): `let footer = footer(r, &waiting);`
- head line 279 (base 279): `let facts = facts(r, &pipeline);`
- head line 280 (base 280): `let agents = roster.len();`
- head line 281 (base 281): `let _ = plan;`
- head line 283 (base 283): `quiet_line: (!quiet.is_empty()).then(|| {`
- head line 284 (base 284): `format!(`
- head line 286 (base 286): `quiet.iter().map(|i| format!("{}, {}", i.name, i.progress)).collect::<Vec<_>>().join("; ")`
- head line 288 (base 288): `}),`
- head line 289 (base 289): `initiative_count: (initiatives.len() + quiet.len()) as u64,`
- head line 290 (base 290): `initiatives,`
- head line 291 (base 291): `quiet_initiatives: quiet,`
- head line 292 (base 292): `agent_words: if agents == 1 { "1 agent".into() } else { format!("{agents} agents") },`
- head line 293 (base 293): `roster_title: "Agents".into(),`
- head line 294 (base 294): `pipeline,`
- head line 295 (base 295): `roster,`
- head line 296 (base 296): `footer,`
- head line 297 (base 297): `waiting,`
- head line 298 (base 298): `facts,`

Lost in `crates/client/src/plan_view/ffi.rs`:

- head line 10 (base 10): `guarded(0, || {`
- head line 11 (base 11): `let Some(request) = (unsafe { super::read_str(request) }) else { return 0; };`
- head line 12 (base 12): `super::spill(&crate::plan_view::json(&request), out, capacity)`
- head line 13 (base 13): `})`

Lost in `crates/client/src/plan_view/input.rs`:

- head line 41 (base 41): `pub fn words(&self) -> (String, String) {`
- head line 42 (base 42): `let mut rest = String::from(if self.count == 1 { " agent hold" } else { " agent holds" });`
- head line 43 (base 43): `if let Some(cpu) = self.cpu_percent { rest.push_str(&format!(", {cpu:.1}% CPU")); }`
- head line 44 (base 44): `rest.push_str(&format!(", {} orphaned", self.orphans));`
- head line 45 (base 45): `if let Some(zombies) = self.zombies { rest.push_str(&format!(", {zombies} zombie{}", if zombies == 1`
- head line 46 (base 46): `(self.count.to_string(), rest)`
- head line 47 (base 47): `}`
- head line 71 (base 71): `pub fn total(&self) -> u64 {`
- head line 72 (base 72): `self.backlog + self.todo + self.needs_decision + self.in_progress + self.in_review + self.done`
- head line 73 (base 73): `}`
- head line 105 (base 105): `pub fn total(&self) -> u64 {`
- head line 106 (base 106): `self.input_tokens + self.output_tokens + self.cache_read_tokens + self.cache_write_tokens`
- head line 107 (base 107): `}`
- head line 244 (base 244): `fn default() -> Self {`
- head line 245 (base 245): `Context {`
- head line 246 (base 246): `needs_you: 0,`
- head line 247 (base 247): `statuses: BTreeMap::new(),`
- head line 248 (base 248): `activity: BTreeMap::new(),`
- head line 249 (base 249): `titles: BTreeMap::new(),`
- head line 250 (base 250): `agents_supported: true,`
- head line 251 (base 251): `utc_offset: 0,`
- head line 252 (base 252): `style: super::words::Style::Apple,`
- head line 253 (base 253): `}`
- head line 254 (base 254): `}`

Lost in `crates/client/src/plan_view/landing_queue.rs`:

- head line 13 (base 13): `fn elapsed(plan: &input::Plan, since: i64) -> String {`
- head line 14 (base 14): `let seconds = plan.now_ms.saturating_sub(since).max(0) / 1000;`
- head line 15 (base 15): `if since <= 0 { "Time unavailable".to_owned() }`
- head line 16 (base 16): `else if seconds < 60 { "Less than a minute in this step".to_owned() }`
- head line 17 (base 17): `else if seconds < 3600 { format!("{} min in this step", seconds / 60) }`
- head line 18 (base 18): `else { format!("{} hr {} min in this step", seconds / 3600, seconds % 3600 / 60) }`
- head line 19 (base 19): `}`
- head line 21 (base 21): `fn ticket(plan: &input::Plan, context: &input::Context, key: &str) -> String {`
- head line 22 (base 22): `let line = plan.lines.iter().find(|l| l.key == key);`
- head line 23 (base 23): `let title = line.map(|l| l.title.as_str()).filter(|t| !t.is_empty())`
- head line 24 (base 24): `.or_else(|| plan.cards.iter().find(|c| c.key == key).map(|c| c.title.as_str()).filter(|t| !t.is_empt`
- head line 25 (base 25): `.or_else(|| line.and_then(|l| context.titles.get(&l.task)).map(String::as_str));`
- head line 26 (base 26): `title.map_or_else(|| key.to_owned(), |t| format!("{key} · {t}"))`
- head line 27 (base 27): `}`
- head line 33 (base 33): `fn runner_rows<'a>(plan: &'a input::Plan, context: &'a input::Context, workflow: bool) -> impl Itera`
- head line 34 (base 34): `plan.landings.iter().filter_map(move |l| {`
- head line 35 (base 35): `let main_red = l.title == farcooler_core::MAIN_IS_RED;`
- head line 36 (base 36): `let live = l.number == 0 && l.state != "landed" && l.state != "dropped";`
- head line 37 (base 37): `if !main_red && (workflow || !live) {`
- head line 38 (base 38): `return None;`
- head line 39 (base 39): `}`
- head line 40 (base 40): `let phase = if main_red { LandingPhase::CiFailed } else { LandingPhase::of(l.phase.as_deref().unwrap`
- head line 41 (base 41): `let since = l.phase_since.unwrap_or(l.state_since);`
- head line 42 (base 42): `let mut lines = vec![phase.word(context.style), elapsed(plan, since)];`
- head line 43 (base 43): `lines.extend(l.tickets.iter().map(|t| ticket(plan, context, &t.key)));`
- head line 44 (base 44): `Some(LandingGroupView { id: l.id.clone(), title: l.title.clone(), lines })`
- head line 45 (base 45): `})`
- head line 46 (base 46): `}`
- head line 48 (base 48): `pub(super) fn groups(plan: &input::Plan, context: &input::Context, workflow: Option<&Presentation>) `
- head line 49 (base 49): `runner_rows(plan, context, workflow.is_some()).chain(workflow.into_iter().flat_map(|w| &w.landing_gr`
- head line 50 (base 50): `let mut lines = vec![g.step.clone(), elapsed(plan, g.since)];`
- head line 51 (base 51): `if let Some(wait) = &g.heavy_lock_wait { lines.push(wait.clone()); }`
- head line 52 (base 52): `lines.extend(g.members.iter().map(|key| ticket(plan, context, key)));`
- head line 53 (base 53): `if g.split { lines.push("Split after a gate failed".into()); }`
- head line 54 (base 54): `if let Some(f) = &g.failure {`
- head line 55 (base 55): `lines.push(format!("Failed job: {}", f.job));`
- head line 56 (base 56): `lines.push(f.first_line.clone());`
- head line 57 (base 57): `}`
- head line 58 (base 58): `LandingGroupView { id: g.id.clone(), title: g.label.clone(), lines }`
- head line 59 (base 59): `})).collect()`

Lost in `crates/client/src/plan_view/words.rs`:

- head line 28 (base 28): `pub fn label(self, sentence: &str) -> String {`
- head line 29 (base 29): `match self {`
- head line 30 (base 30): `Style::Material => capitalize(sentence),`
- head line 31 (base 31): `Style::Apple => title_case(sentence),`
- head line 33 (base 33): `}`
- head line 37 (base 37): `pub fn from_title(self, title: &str) -> String {`
- head line 38 (base 38): `match self {`
- head line 39 (base 39): `Style::Material => sentence_case(title),`
- head line 40 (base 40): `Style::Apple => title.to_string(),`
- head line 42 (base 42): `}`
- head line 46 (base 46): `pub fn capitalize(text: &str) -> String {`
- head line 47 (base 47): `let mut chars = text.chars();`
- head line 48 (base 48): `chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()`
- head line 49 (base 49): `}`
- head line 54 (base 54): `pub fn title_case(sentence: &str) -> String {`
- head line 55 (base 55): `let words: Vec<&str> = sentence.split(' ').collect();`
- head line 56 (base 56): `let last = words.len().saturating_sub(1);`
- head line 57 (base 57): `words`
- head line 58 (base 58): `.iter()`
- head line 59 (base 59): `.enumerate()`
- head line 60 (base 60): `.map(|(i, word)| {`
- head line 61 (base 61): `let bare = word.trim_end_matches([',', '.', ':']);`
- head line 62 (base 62): `if i != 0 && i != last && SMALL.contains(&bare) {`
- head line 63 (base 63): `return word.to_string();`
- head line 64 (base 64): `}`
- head line 65 (base 65): `capitalize(word)`
- head line 66 (base 66): `})`
- head line 68 (base 68): `.join(" ")`
- head line 69 (base 69): `}`
- head line 74 (base 74): `pub fn sentence_case(title: &str) -> String {`
- head line 75 (base 75): `title`
- head line 76 (base 76): `.split(' ')`
- head line 77 (base 77): `.enumerate()`
- head line 78 (base 78): `.map(|(i, word)| {`
- head line 79 (base 79): `let mut chars = word.chars();`
- head line 80 (base 80): `let first = chars.next();`
- head line 81 (base 81): `let rest: String = chars.collect();`
- head line 82 (base 82): `let capitalized = first.is_some_and(char::is_uppercase)`
- head line 83 (base 83): `&& !rest.is_empty()`
- head line 84 (base 84): `&& rest.chars().all(|c| !c.is_alphabetic() || c.is_lowercase());`

Lost in `crates/client/src/recovery_view.rs`:

- head line 5 (base 5): `pub fn view(count: usize, current: bool) -> Value {`
- head line 6 (base 6): `json!({`
- head line 7 (base 7): `"title": "Saved Copies",`
- head line 8 (base 8): `"explanation": "Each passkey keeps one sealed recovery copy shared by its browsers. Clearing a copy `
- head line 9 (base 9): `"close": "Close",`
- head line 10 (base 10): `"loading": "Loading saved copies…",`
- head line 11 (base 11): `"loadFailed": "Far Cooler couldn’t load your saved copies. Close this window and try again.",`
- head line 12 (base 12): `"summary": match count {`
- head line 13 (base 13): `0 => "No saved copies.".to_owned(),`
- head line 14 (base 14): `1 => "1 saved copy.".to_owned(),`
- head line 15 (base 15): `n => format!("{n} saved copies."),`
- head line 17 (base 17): `"passkey": if current { "This browser’s passkey" } else { "Another passkey" },`
- head line 18 (base 18): `"clear": "Clear Copy",`
- head line 19 (base 19): `"cleared": if count == 0 { "No saved copies." } else { "Saved copy cleared." },`
- head line 20 (base 20): `"clearFailed": "Far Cooler couldn’t clear that saved copy. Try again.",`
- head line 21 (base 21): `"signingOut": "Signing out…",`
- head line 22 (base 22): `"deleteTitle": "Your saved copy may still be at Far Cooler",`
- head line 23 (base 23): `"deleteDetail": "Far Cooler couldn’t confirm that your passkey’s shared recovery copy was deleted. I`
- head line 24 (base 24): `"retry": "Retry Delete",`
- head line 25 (base 25): `"anyway": "Sign Out Anyway",`
- head line 27 (base 27): `}`
- head line 34 (base 34): `fn counts_and_passkey_identity() {`
- head line 35 (base 35): `assert_eq!(view(0, false)["summary"], "No saved copies.");`
- head line 36 (base 36): `assert_eq!(view(1, true)["summary"], "1 saved copy.");`
- head line 37 (base 37): `assert_eq!(view(2, false)["summary"], "2 saved copies.");`
- head line 38 (base 38): `assert_eq!(view(1, true)["passkey"], "This browser’s passkey");`
- head line 39 (base 39): `assert_eq!(view(1, false)["passkey"], "Another passkey");`
- head line 40 (base 40): `assert_eq!(view(0, false)["cleared"], "No saved copies.");`
- head line 41 (base 41): `assert_eq!(view(1, false)["cleared"], "Saved copy cleared.");`
- head line 42 (base 42): `}`
- head line 45 (base 45): `fn bundled_view_is_the_shared_view() {`
- head line 47 (base 47): `serde_json::from_str(include_str!("testdata/recovery-view.json")).unwrap();`
- head line 48 (base 48): `assert_eq!(view(2, true), fixture);`
- head line 49 (base 49): `}`

Lost in `crates/client/src/rows_json.rs`:

- head line 11 (base 11): `fn row_json(row: &farcooler_protocol::v1::AgentRow) -> Value {`
- head line 12 (base 12): `let mut out = serde_json::from_str(&row.row_json).unwrap_or_else(|_| json!({ "id": row.id, "ord": ro`
- head line 13 (base 13): `farcooler_core::session_log::projector::words::backfill(&mut out);`
- head line 14 (base 14): `out`
- head line 15 (base 15): `}`
- head line 18 (base 18): `pub fn rows_page_json(page: &farcooler_protocol::v1::AgentRowPage) -> Value {`
- head line 19 (base 19): `json!({`
- head line 20 (base 20): `"epoch": page.epoch,`
- head line 21 (base 21): `"rev": page.rev,`
- head line 22 (base 22): `"moreBefore": page.more_before,`
- head line 23 (base 23): `"rows": page.rows.iter().map(row_json).collect::<Vec<_>>(),`
- head line 25 (base 25): `}`
- head line 29 (base 29): `pub fn changes_json(follow: &farcooler_protocol::v1::AgentRowChanges) -> Value {`
- head line 31 (base 31): `let changes: Vec<Value> = follow`
- head line 32 (base 32): `.changes`
- head line 33 (base 33): `.iter()`
- head line 34 (base 34): `.map(|change| {`
- head line 35 (base 35): `let kind = match Kind::try_from(change.kind) {`
- head line 36 (base 36): `Ok(Kind::Insert) => "insert",`
- head line 37 (base 37): `Ok(Kind::Remove) => "remove",`
- head line 38 (base 38): `_ => "update",`
- head line 40 (base 40): `let mut out = json!({ "kind": kind, "id": change.id, "rev": change.rev });`
- head line 41 (base 41): `if let Some(row) = &change.row {`
- head line 42 (base 42): `out["row"] = row_json(row);`
- head line 43 (base 43): `}`
- head line 44 (base 44): `out`
- head line 45 (base 45): `})`
- head line 47 (base 47): `json!({ "epoch": follow.epoch, "rev": follow.rev, "reset": follow.reset, "changes": changes })`
- head line 48 (base 48): `}`

Lost in `crates/client/src/session.rs`:

- head line 125 (base 125): `pub fn word(&self) -> &'static str {`
- head line 126 (base 126): `match self {`
- head line 127 (base 127): `SessionError::Ssh(e) => e.word(),`
- head line 128 (base 128): `SessionError::Protocol(_) => "protocol",`
- head line 129 (base 129): `SessionError::WrongResult { .. } => "wrong_result",`
- head line 130 (base 130): `SessionError::DaemonMissing { .. } => "daemon_missing",`
- head line 131 (base 131): `SessionError::VersionMismatch { .. } => "version_mismatch",`
- head line 132 (base 132): `SessionError::Refused { .. } => "refused",`
- head line 133 (base 133): `SessionError::Disconnected(_) => "disconnected",`
- head line 134 (base 134): `SessionError::TimedOut { .. } => "timed_out",`
- head line 137 (base 137): `}`
- head line 148 (base 148): `pub fn is_disconnect(&self) -> bool {`
- head line 149 (base 149): `match self {`
- head line 152 (base 152): `| SessionError::DaemonMissing { .. } => true,`
- head line 153 (base 153): `SessionError::NotSent(inner) => inner.is_disconnect(),`
- head line 158 (base 158): `| SessionError::TimedOut { .. } => false,`
- head line 160 (base 160): `}`
- head line 164 (base 164): `fn from(error: ClientError) -> Self {`
- head line 165 (base 165): `match error {`
- head line 169 (base 169): `SessionError::DaemonMissing { daemon: daemon_binary() }`
- head line 179 (base 179): `ClientError::Codec(CodecError::Io(e)) => SessionError::Disconnected(e.to_string()),`
- head line 181 (base 181): `SessionError::Disconnected(e.to_string())`
- head line 191 (base 191): `SessionError::Refused { code, retryable, message, what }`
- head line 193 (base 193): `ClientError::TimedOut { method, after } => SessionError::TimedOut { method, after },`
- head line 194 (base 194): `ClientError::NotWritten(cause) => SessionError::NotSent(Box::new((*cause).into())),`
- head line 195 (base 195): `other => SessionError::Protocol(other.to_string()),`
- head line 197 (base 197): `}`
- head line 338 (base 338): `fn of(payload: farcooler_protocol::v1::event::Payload) -> Option<Self> {`
- head line 340 (base 340): `match payload {`
- head line 345 (base 345): `| Payload::FleetChanged(_) => Some(FleetEvent::Fleet),`
- head line 353 (base 353): `| Payload::TerminalWriterChanged(_) => None,`
- head line 360 (base 360): `Payload::PlanChanged(p) => Some(FleetEvent::Plan { workspace: uuid_of(&p.workspace_id) }),`
- head line 380 (base 380): `Payload::EventsMissed(_) => Some(FleetEvent::Resync),`
- head line 383 (base 383): `Payload::NeedsYouChanged(_) => Some(FleetEvent::NeedsYou),`
- head line 384 (base 384): `Payload::DeviceReleased(_) => Some(FleetEvent::Released),`
- head line 386 (base 386): `workspace: uuid_of(&r.workspace_id),`
- head line 387 (base 387): `floor_ms: r.floor_ms,`
- head line 388 (base 388): `opened: r.opened.iter().map(|m| (uuid_of(&m.task_id), m.opened_ms)).collect(),`
- head line 399 (base 399): `Payload::TaskChanged(t) => Some(FleetEvent::Task {`
- head line 400 (base 400): `repository: uuid_of(&t.repository_id),`

Lost in `crates/client/src/session/approval.rs`:

- head line 27 (base 27): `pub fn describe(bytes: &[u8]) -> Option<serde_json::Value> {`
- head line 28 (base 28): `let asked = Request::decode(bytes).ok()?;`
- head line 29 (base 29): `if asked.encode_to_vec() != bytes {`
- head line 31 (base 31): `}`
- head line 32 (base 32): `let detail = match asked.payload? {`
- head line 33 (base 33): `request::Payload::ClientRevoke(p) => serde_json::json!({ "clientId": p.client_id, "withAdded": p.wit`
- head line 44 (base 44): `_ => return None,`
- head line 46 (base 46): `Some(serde_json::json!({ "method": asked.method, "detail": detail }))`
- head line 47 (base 47): `}`
- head line 50 (base 50): `pub fn item_json(state: &ApprovalState, host_pin: &str) -> Option<serde_json::Value> {`
- head line 51 (base 51): `let action = describe(&state.action_bytes)?;`
- head line 52 (base 52): `let to_sign = statement(host_pin, &state.device_id, &state.action_bytes, &state.nonce);`
- head line 53 (base 53): `Some(serde_json::json!({`
- head line 54 (base 54): `"id": state.id,`
- head line 55 (base 55): `"state": state.state,`
- head line 56 (base 56): `"action": action,`
- head line 57 (base 57): `"deviceId": state.device_id,`
- head line 58 (base 58): `"deviceName": state.device_name,`
- head line 59 (base 59): `"targetName": state.target_name,`
- head line 60 (base 60): `"expiresAt": state.expires_at,`
- head line 61 (base 61): `"statement": farcooler_core::base64::encode(&to_sign),`
- head line 62 (base 62): `}))`
- head line 63 (base 63): `}`
- head line 68 (base 68): `pub async fn approval_ask(&self, method: &str, args: &serde_json::Value) -> Result<ApprovalState, Se`
- head line 69 (base 69): `require(self.capabilities(), farcooler_protocol::capability::PHONE_APPROVAL, "approval.ask")?;`
- head line 70 (base 70): `let built = build(method, args)?;`
- head line 84 (base 84): `}`
- head line 87 (base 87): `pub async fn approval_status(&self, id: &str) -> Result<ApprovalState, SessionError> {`
- head line 88 (base 88): `let payload = request::Payload::ApprovalId(ApprovalId { id: id.to_string() });`
- head line 89 (base 89): `let required = vec![farcooler_protocol::capability::PHONE_APPROVAL.to_string()];`
- head line 90 (base 90): `match self.value_requiring("approval.status", None, Some(payload), required).await? {`
- head line 94 (base 94): `}`
- head line 121 (base 121): `pub async fn approval_list(&self, host_pin: &str) -> Result<Vec<serde_json::Value>, SessionError> {`
- head line 122 (base 122): `let required = vec![farcooler_protocol::capability::PHONE_APPROVAL.to_string()];`
- head line 123 (base 123): `match self.value_requiring("approval.list", None, None, required).await? {`
- head line 127 (base 127): `}`
- head line 141 (base 141): `pub async fn approval_deny(&self, id: &str) -> Result<ApprovalState, SessionError> {`
- head line 142 (base 142): `let payload = request::Payload::ApprovalId(ApprovalId { id: id.to_string() });`
- head line 143 (base 143): `let required = vec![farcooler_protocol::capability::PHONE_APPROVAL.to_string()];`
- head line 144 (base 144): `match self.value_requiring("approval.deny", None, Some(payload), required).await? {`

Lost in `crates/client/src/session/board_order.rs`:

- head line 4 (base 4): `pub(super) async fn task_pages(`
- head line 5 (base 5): `&self, target: Uuid, mut list: farcooler_protocol::v1::TaskListRequest, required: Vec<String>,`
- head line 6 (base 6): `) -> Result<farcooler_protocol::v1::TaskList, SessionError> {`
- head line 10 (base 10): `let mut whole = farcooler_protocol::v1::TaskList::default();`
- head line 11 (base 11): `let mut restarted = false;`
- head line 13 (base 13): `list.page_after = Some(whole.next_page_after.take().unwrap_or_default());`
- head line 14 (base 14): `let payload = request::Payload::TaskList(list.clone());`
- head line 15 (base 15): `let page = match self.value_requiring("task.list", Some(target), Some(payload), required.clone()).aw`
- head line 16 (base 16): `Ok(result::Value::TaskList(page)) => page,`
- head line 18 (base 18): `Err(_) if !restarted && list.page_after.as_ref().is_some_and(|a| !a.is_empty()) => {`
- head line 23 (base 23): `Err(e) => return Err(e),`
- head line 25 (base 25): `if whole.reads.is_none() { whole.reads = page.reads; }`
- head line 26 (base 26): `whole.items.extend(page.items);`
- head line 27 (base 27): `match page.next_page_after.filter(|next| !next.is_empty() && Some(next) != list.page_after.as_ref())`
- head line 28 (base 28): `Some(next) => whole.next_page_after = Some(next),`
- head line 29 (base 29): `None => break,`
- head line 32 (base 32): `Ok(whole)`
- head line 33 (base 33): `}`
- head line 52 (base 52): `pub async fn reorder_task(&self, task: Uuid, anchor: Uuid, after: bool) -> Result<(), SessionError> `
- head line 53 (base 53): `require(self.capabilities(), farcooler_protocol::capability::BOARD_ORDER, "task.reorder")?;`
- head line 54 (base 54): `let request = task_reorder_request(task, anchor, after, "user".into());`
- head line 55 (base 55): `match self.value(&request.method, Some(task), request.payload).await? {`
- head line 56 (base 56): `result::Value::Empty(_) => Ok(()),`
- head line 59 (base 59): `}`
- head line 62 (base 62): `pub fn task_reorder_request(task: Uuid, anchor: Uuid, after: bool, actor: String) -> farcooler_proto`
- head line 64 (base 64): `let anchor = bytes::Bytes::copy_from_slice(anchor.as_bytes());`
- head line 66 (base 66): `target_resource_id: Some(bytes::Bytes::copy_from_slice(task.as_bytes())),`
- head line 68 (base 68): `task_id: bytes::Bytes::copy_from_slice(task.as_bytes()),`
- head line 69 (base 69): `placement: Some(if after { Placement::After(anchor) } else { Placement::Before(anchor) }),`
- head line 70 (base 70): `actor,`
- head line 72 (base 72): `..farcooler_transport::request("task.reorder")`
- head line 74 (base 74): `}`

Lost in `crates/client/src/session/board_reads.rs`:

- head line 31 (base 31): `pub fn reads_json(reads: &pb::BoardReads) -> Value {`
- head line 32 (base 32): `json!({`
- head line 33 (base 33): `"workspace_id": uuid_of(&reads.workspace_id).to_string(),`
- head line 34 (base 34): `"floor_ms": reads.floor_ms,`
- head line 35 (base 35): `"opened": reads.opened.iter().map(|m| json!({`
- head line 36 (base 36): `"task_id": uuid_of(&m.task_id).to_string(),`
- head line 37 (base 37): `"opened_ms": m.opened_ms,`
- head line 40 (base 40): `}`
- head line 43 (base 43): `pub(crate) fn into_wire(self, workspace: Uuid) -> pb::WorkspaceMarkRead {`
- head line 45 (base 45): `workspace_id: bytes::Bytes::copy_from_slice(workspace.as_bytes()),`
- head line 46 (base 46): `floor_ms: self.floor_ms,`
- head line 47 (base 47): `opened: self`
- head line 48 (base 48): `.opened`
- head line 49 (base 49): `.into_iter()`
- head line 51 (base 51): `task_id: bytes::Bytes::copy_from_slice(task.as_bytes()),`
- head line 52 (base 52): `opened_ms: ms,`
- head line 53 (base 53): `})`
- head line 56 (base 56): `}`
- head line 65 (base 65): `pub async fn mark_read(&self, workspace: Uuid, raise: MarkRead) -> Result<Value, SessionError> {`
- head line 66 (base 66): `require(self.capabilities(), farcooler_protocol::capability::BOARD_READS, "workspace.mark_read")?;`
- head line 67 (base 67): `let payload = request::Payload::WorkspaceMarkRead(raise.into_wire(workspace));`
- head line 68 (base 68): `match self.value("workspace.mark_read", Some(workspace), Some(payload)).await? {`
- head line 69 (base 69): `result::Value::BoardReads(r) => Ok(reads_json(&r)),`
- head line 72 (base 72): `}`
- head line 80 (base 80): `fn a_boards_reads_are_json_with_uuid_strings() {`
- head line 81 (base 81): `let (ws, task) = (Uuid::now_v7(), Uuid::now_v7());`
- head line 82 (base 82): `let wire = MarkRead { floor_ms: Some(5), opened: vec![(task, 9)] }.into_wire(ws);`
- head line 83 (base 83): `assert_eq!(wire.floor_ms, Some(5));`
- head line 84 (base 84): `let reads = pb::BoardReads { workspace_id: wire.workspace_id.clone(), floor_ms: 5, opened: wire.open`
- head line 85 (base 85): `assert_eq!(`
- head line 86 (base 86): `reads_json(&reads),`
- head line 87 (base 87): `json!({`
- head line 88 (base 88): `"workspace_id": ws.to_string(),`
- head line 89 (base 89): `"floor_ms": 5,`
- head line 90 (base 90): `"opened": [{ "task_id": task.to_string(), "opened_ms": 9 }],`
- head line 93 (base 93): `}`
- head line 98 (base 98): `fn the_event_carries_the_boards_state() {`
- head line 100 (base 100): `let (ws, task) = (Uuid::now_v7(), Uuid::now_v7());`
- head line 101 (base 101): `let news = super::super::FleetEvent::of(Payload::BoardReadsChanged(pb::BoardReads {`
- head line 102 (base 102): `workspace_id: bytes::Bytes::copy_from_slice(ws.as_bytes()),`

Lost in `crates/client/src/session/bring_draft.rs`:

- head line 17 (base 17): `pub async fn bring_draft(&self, terminal: Uuid, expected: Option<&str>) -> Result<BroughtDraft, Sess`
- head line 18 (base 18): `require(self.capabilities(), BRING_DRAFT, "terminal.bring_draft")?;`
- head line 19 (base 19): `let payload = request::Payload::BringDraft(pb::BringDraft {`
- head line 20 (base 20): `terminal_id: bytes::Bytes::copy_from_slice(terminal.as_bytes()),`
- head line 21 (base 21): `expected: expected.unwrap_or_default().to_string(),`
- head line 22 (base 22): `});`
- head line 24 (base 24): `match self.value_requiring("terminal.bring_draft", Some(terminal), Some(payload), Vec::new()).await?`
- head line 25 (base 25): `result::Value::BroughtDraft(brought) => Ok(brought),`
- head line 28 (base 28): `}`

Lost in `crates/client/src/session/changes.rs`:

- head line 22 (base 22): `pub(super) async fn change_set_record(`
- head line 23 (base 23): `&self,`
- head line 24 (base 24): `worktree: Uuid,`
- head line 25 (base 25): `fresh: bool,`
- head line 26 (base 26): `) -> Result<farcooler_protocol::v1::ChangeSet, SessionError> {`
- head line 28 (base 28): `request::Payload::ChangeSetRequest(farcooler_protocol::v1::ChangeSetRequest {`
- head line 29 (base 29): `worktree_id: bytes::Bytes::copy_from_slice(worktree.as_bytes()),`
- head line 30 (base 30): `selector: None,`
- head line 31 (base 31): `fresh,`
- head line 32 (base 32): `});`
- head line 33 (base 33): `match self.value("changes.change_set", None, Some(payload)).await? {`
- head line 34 (base 34): `result::Value::ChangeSet(cs) => Ok(cs),`
- head line 37 (base 37): `}`
- head line 45 (base 45): `pub async fn file_diff(`
- head line 46 (base 46): `&self,`
- head line 47 (base 47): `worktree: Uuid,`
- head line 48 (base 48): `path: &str,`
- head line 49 (base 49): `scope: &str,`
- head line 50 (base 50): `context: u32,`
- head line 51 (base 51): `) -> Result<serde_json::Value, SessionError> {`
- head line 52 (base 52): `Ok(file_diff_json(&self.file_diff_record(worktree, path, scope, 0, context).await?))`
- head line 53 (base 53): `}`
- head line 55 (base 55): `pub(super) async fn file_diff_record(`
- head line 56 (base 56): `&self,`
- head line 57 (base 57): `worktree: Uuid,`
- head line 58 (base 58): `path: &str,`
- head line 59 (base 59): `scope: &str,`
- head line 60 (base 60): `from_hunk: u32,`
- head line 61 (base 61): `context: u32,`
- head line 62 (base 62): `) -> Result<farcooler_protocol::v1::FileDiff, SessionError> {`
- head line 64 (base 64): `let kind = match scope {`
- head line 70 (base 70): `"" | "branch" => Kind::Range(farcooler_protocol::v1::Empty {}),`
- head line 73 (base 73): `let payload = request::Payload::FileDiffRequest(farcooler_protocol::v1::FileDiffRequest {`
- head line 74 (base 74): `worktree_id: bytes::Bytes::copy_from_slice(worktree.as_bytes()),`
- head line 75 (base 75): `selector: Some(farcooler_protocol::v1::DiffSelector { kind: Some(kind) }),`
- head line 76 (base 76): `path: path.to_string(),`
- head line 77 (base 77): `from_hunk,`
- head line 78 (base 78): `context,`
- head line 79 (base 79): `});`
- head line 80 (base 80): `match self.value("changes.file_diff", None, Some(payload)).await? {`

Lost in `crates/client/src/session/crash_report.rs`:

- head line 50 (base 50): `pub(crate) fn payload_of(args: &Value) -> Result<pb::CrashReport, SessionError> {`
- head line 51 (base 51): `let a: Args = serde_json::from_value(args.clone())`
- head line 52 (base 52): `.map_err(|e| SessionError::Protocol(format!("crash.report takes a signature only: {e}")))?;`
- head line 54 (base 54): `kind: a.kind,`
- head line 55 (base 55): `exception_type: a.exception_type,`
- head line 56 (base 56): `exception_code: a.exception_code,`
- head line 57 (base 57): `signal: a.signal,`
- head line 58 (base 58): `exception_name: a.exception_name,`
- head line 59 (base 59): `frames: a`
- head line 60 (base 60): `.frames`
- head line 61 (base 61): `.into_iter()`
- head line 62 (base 62): `.map(|f| pb::CrashFrame { binary: f.binary, offset: f.offset, symbol: f.symbol, depth: f.depth, own:`
- head line 64 (base 64): `app_version: a.app_version,`
- head line 65 (base 65): `app_build: a.app_build,`
- head line 66 (base 66): `os: a.os,`
- head line 68 (base 68): `}`
- head line 72 (base 72): `pub async fn crash_report(&self, args: &Value) -> Result<Value, SessionError> {`
- head line 73 (base 73): `require(self.capabilities(), CRASH_REPORTS, "crash.report")?;`
- head line 74 (base 74): `let payload = request::Payload::CrashReport(payload_of(args)?);`
- head line 79 (base 79): `}`
- head line 86 (base 86): `fn signature() -> Value {`
- head line 87 (base 87): `json!({`
- head line 88 (base 88): `"kind": "crash", "exception_type": 1, "exception_code": 0, "signal": 11,`
- head line 89 (base 89): `"exception_name": "", "app_version": "1.4", "app_build": "1093", "os": "iPhone OS 26.1 (23B85)",`
- head line 90 (base 90): `"frames": [{ "binary": "FarCooler", "offset": 7982, "symbol": "", "depth": 0, "own": true }],`
- head line 92 (base 92): `}`
- head line 96 (base 96): `fn a_signature_becomes_the_payload() {`
- head line 97 (base 97): `let p = payload_of(&signature()).unwrap();`
- head line 98 (base 98): `assert_eq!((p.kind.as_str(), p.exception_type, p.signal, p.app_build.as_str()), ("crash", Some(1), S`
- head line 99 (base 99): `assert_eq!(p.frames, vec![pb::CrashFrame { binary: "FarCooler".into(), offset: 7982, symbol: String:`
- head line 100 (base 100): `}`
- head line 106 (base 106): `fn the_phones_signature_is_taken() {`
- head line 107 (base 107): `let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../test/fixtures/crash-report/s`
- head line 108 (base 108): `let args: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();`
- head line 109 (base 109): `let p = payload_of(&args).unwrap();`
- head line 110 (base 110): `assert_eq!((p.exception_name.as_str(), p.frames.len()), ("NSInvalidArgumentException", 11));`
- head line 111 (base 111): `assert_eq!(p.frames.iter().filter(|f| f.own).map(|f| f.depth).collect::<Vec<_>>(), [11]);`
- head line 112 (base 112): `}`
- head line 117 (base 117): `fn anything_more_is_refused() {`
- head line 118 (base 118): `for (at, key) in [(None, "composedMessage"), (None, "callStackTree"), (Some(0), "threadName"), (Some`

Lost in `crates/client/src/session/draft_prompt.rs`:

- head line 79 (base 79): `pub async fn compose_with_files(`
- head line 80 (base 80): `&self,`
- head line 81 (base 81): `terminal: Uuid,`
- head line 82 (base 82): `text: &str,`
- head line 83 (base 83): `images: &[(String, Vec<u8>)],`
- head line 84 (base 84): `files: &[(String, Vec<u8>)],`
- head line 85 (base 85): `) -> Result<bool, SessionError> {`
- head line 87 (base 87): `require(self.capabilities(), AGENT_COMPOSE, "terminal.compose")?;`
- head line 88 (base 88): `if !images.is_empty() || text.trim_end().contains(['\n', '\r']) {`
- head line 89 (base 89): `require(self.capabilities(), COMPOSE, "terminal.compose")?;`
- head line 90 (base 90): `}`
- head line 91 (base 91): `if !files.is_empty() {`
- head line 92 (base 92): `require(self.capabilities(), COMPOSE_FILES, "terminal.compose")?;`
- head line 93 (base 93): `require(self.capabilities(), COMPOSE_UPLOAD, "terminal.compose")?;`
- head line 94 (base 94): `files_fit(files)?;`
- head line 95 (base 95): `}`
- head line 96 (base 96): `let upload = !images.is_empty() && self.can(COMPOSE_UPLOAD);`
- head line 97 (base 97): `images_fit(images, upload)?;`
- head line 98 (base 98): `let mut blocks = vec![pb::AgentPromptBlock { content: Some(Content::Text(text.to_string())) }];`
- head line 99 (base 99): `for (mime, data) in images {`
- head line 100 (base 100): `let content = if upload {`
- head line 101 (base 101): `Content::StagedImage(crate::actions::stage_compose_image(&self.client, terminal, mime, data).await?)`
- head line 103 (base 103): `Content::Image(pb::ImageBlock { mime_type: mime.clone(), data: bytes::Bytes::copy_from_slice(data) }`
- head line 105 (base 105): `blocks.push(pb::AgentPromptBlock { content: Some(content) });`
- head line 107 (base 107): `for (name, data) in files {`
- head line 108 (base 108): `let transfer_id = crate::actions::stage_compose_image(&self.client, terminal, "application/octet-str`
- head line 109 (base 109): `let file = pb::StagedFile { transfer_id, name: name.clone() };`
- head line 110 (base 110): `blocks.push(pb::AgentPromptBlock { content: Some(Content::StagedFile(file)) });`
- head line 112 (base 112): `let payload = request::Payload::AgentPrompt(pb::AgentPrompt {`
- head line 113 (base 113): `terminal_id: bytes::Bytes::copy_from_slice(terminal.as_bytes()),`
- head line 114 (base 114): `blocks,`
- head line 115 (base 115): `hold_behind_dialog: false,`
- head line 116 (base 116): `});`
- head line 119 (base 119): `let mut required = if upload || !files.is_empty() { vec![COMPOSE_UPLOAD.to_string()] } else { Vec::n`
- head line 120 (base 120): `if !files.is_empty() {`
- head line 121 (base 121): `required.push(COMPOSE_FILES.to_string());`
- head line 122 (base 122): `}`
- head line 125 (base 125): `match self.value_requiring("terminal.compose", Some(terminal), Some(payload), required).await? {`
- head line 126 (base 126): `result::Value::TerminalTold(told) => Ok(told.queued),`
- head line 129 (base 129): `}`

Lost in `crates/client/src/session/enroll_wire.rs`:

- head line 14 (base 14): `pub(super) fn enroll_payload(`
- head line 15 (base 15): `public_key: &str,`
- head line 16 (base 16): `label: &str,`
- head line 17 (base 17): `client_id: &str,`
- head line 18 (base 18): `scope: &str,`
- head line 19 (base 19): `shell_access: bool,`
- head line 20 (base 20): `for_teammate: bool,`
- head line 21 (base 21): `teammate: Option<farcooler_protocol::v1::TeammateBind>,`
- head line 22 (base 22): `model: &str,`
- head line 23 (base 23): `) -> Result<request::Payload, SessionError> {`
- head line 24 (base 24): `let Some(scope) = scope_from_word(scope) else {`
- head line 25 (base 25): `return Err(SessionError::Protocol("a device is enrolled at read, control or host_admin".into()));`
- head line 27 (base 27): `Ok(request::Payload::ClientEnroll(farcooler_protocol::v1::ClientEnroll {`
- head line 28 (base 28): `public_key: public_key.to_string(),`
- head line 29 (base 29): `label: label.to_string(),`
- head line 30 (base 30): `client_id: client_id.to_string(),`
- head line 31 (base 31): `scope: scope as i32,`
- head line 32 (base 32): `// False is the restricted line and the proto's default; true is the`
- head line 33 (base 33): `// plain line, which the daemon refuses unless the scope beside it is`
- head line 34 (base 34): `// host_admin.`
- head line 35 (base 35): `shell_access,`
- head line 36 (base 36): `for_teammate,`
- head line 37 (base 37): `step_up_key: None,`
- head line 38 (base 38): `teammate,`
- head line 39 (base 39): `model: model.to_string(),`
- head line 40 (base 40): `}))`
- head line 41 (base 41): `}`
- head line 46 (base 46): `pub(super) fn enroll_json(r: &farcooler_protocol::v1::ClientEnrollResult) -> serde_json::Value {`
- head line 47 (base 47): `json!({`
- head line 48 (base 48): `"client": r.client.as_ref().map(enrolled_client_json),`
- head line 49 (base 49): `"alreadyEnrolled": r.already_enrolled,`
- head line 51 (base 51): `}`

Lost in `crates/client/src/session/files.rs`:

- head line 23 (base 23): `fn ids(&self) -> (bytes::Bytes, String) {`
- head line 24 (base 24): `match self {`
- head line 25 (base 25): `FilesPlace::Worktree(id) => (bytes::Bytes::copy_from_slice(id.as_bytes()), String::new()),`
- head line 26 (base 26): `FilesPlace::Folder(name) => (bytes::Bytes::new(), name.clone()),`
- head line 28 (base 28): `}`
- head line 33 (base 33): `fn required(&self) -> Vec<String> {`
- head line 34 (base 34): `match self {`
- head line 35 (base 35): `FilesPlace::Worktree(_) => Vec::new(),`
- head line 36 (base 36): `FilesPlace::Folder(_) => vec![READ_ONLY_FOLDERS.to_string()],`
- head line 38 (base 38): `}`
- head line 42 (base 42): `fn check(&self, advertised: &[String], method: &str) -> Result<(), SessionError> {`
- head line 43 (base 43): `require(advertised, WORKTREE_FILES, method)?;`
- head line 44 (base 44): `if matches!(self, FilesPlace::Folder(_)) {`
- head line 45 (base 45): `require(advertised, READ_ONLY_FOLDERS, method)?;`
- head line 46 (base 46): `}`
- head line 47 (base 47): `Ok(())`
- head line 48 (base 48): `}`
- head line 53 (base 53): `pub async fn list_dir(&self, place: &FilesPlace, path: &str) -> Result<Value, SessionError> {`
- head line 54 (base 54): `place.check(self.capabilities(), "worktree.list_dir")?;`
- head line 55 (base 55): `let (worktree_id, folder) = place.ids();`
- head line 57 (base 57): `request::Payload::WorktreeDir(pb::WorktreeDirRequest { worktree_id, folder, path: path.to_string() }`
- head line 58 (base 58): `match self.value_requiring("worktree.list_dir", None, Some(payload), place.required()).await? {`
- head line 59 (base 59): `result::Value::WorktreeDir(d) => Ok(dir_json(&d)),`
- head line 62 (base 62): `}`
- head line 65 (base 65): `pub async fn read_file(&self, place: &FilesPlace, path: &str) -> Result<Value, SessionError> {`
- head line 66 (base 66): `place.check(self.capabilities(), "worktree.read_file")?;`
- head line 67 (base 67): `let (worktree_id, folder) = place.ids();`
- head line 69 (base 69): `request::Payload::WorktreeFile(pb::WorktreeFileRequest { worktree_id, path: path.to_string(), folder`
- head line 70 (base 70): `match self.value_requiring("worktree.read_file", None, Some(payload), place.required()).await? {`
- head line 71 (base 71): `result::Value::WorktreeFile(f) => Ok(file_json(&f)),`
- head line 74 (base 74): `}`
- head line 82 (base 82): `fn a_folder_names_its_capability_and_a_worktree_does_not() {`
- head line 83 (base 83): `assert_eq!(FilesPlace::Folder("logs".into()).required(), ["read_only_folders"]);`
- head line 84 (base 84): `assert!(FilesPlace::Worktree(Uuid::now_v7()).required().is_empty());`
- head line 85 (base 85): `let (id, folder) = FilesPlace::Folder("logs".into()).ids();`
- head line 86 (base 86): `assert!(id.is_empty() && folder == "logs");`
- head line 87 (base 87): `let wt = Uuid::now_v7();`
- head line 88 (base 88): `let (id, folder) = FilesPlace::Worktree(wt).ids();`
- head line 89 (base 89): `assert_eq!(&id[..], wt.as_bytes());`
- head line 90 (base 90): `assert!(folder.is_empty());`

Lost in `crates/client/src/session/glacier_board.rs`:

- head line 26 (base 26): `fn status_of(word: &str) -> Option<TaskStatus> {`
- head line 27 (base 27): `Some(match word {`
- head line 35 (base 35): `_ => return None,`
- head line 37 (base 37): `}`
- head line 39 (base 39): `fn id_text(bytes: &[u8]) -> String {`
- head line 40 (base 40): `Uuid::from_slice(bytes).map(|id| id.to_string()).unwrap_or_default()`
- head line 41 (base 41): `}`
- head line 49 (base 49): `pub fn summary_json(row: &TaskSummary) -> Value {`
- head line 50 (base 50): `json!({`
- head line 51 (base 51): `"id": id_text(&row.id), "key": row.key, "title": row.title,`
- head line 52 (base 52): `"status": crate::tasks_json::status_word(row.status), "since": row.status_since,`
- head line 53 (base 53): `"rank": row.rank, "agent": row.agent,`
- head line 55 (base 55): `}`
- head line 137 (base 137): `fn start_after(rows: &[TaskSummary], after: Option<&str>) -> Result<usize, SessionError> {`
- head line 138 (base 138): `let Some(after) = after else { return Ok(0) };`
- head line 139 (base 139): `match rows.iter().position(|row| id_text(&row.id) == after) {`
- head line 140 (base 140): `Some(at) => Ok(at + 1),`
- head line 141 (base 141): `None => Err(SessionError::Refused {`
- head line 142 (base 142): `code: pb::ErrorCode::InvalidArgument as i32,`
- head line 143 (base 143): `retryable: false,`
- head line 144 (base 144): `message: "page_after is not in the list".into(),`
- head line 145 (base 145): `what: "page_after".into(),`
- head line 146 (base 146): `}),`
- head line 148 (base 148): `}`
- head line 155 (base 155): `fn a_page_cursor_that_left_the_list_is_refused() {`
- head line 156 (base 156): `let id = Uuid::from_u128(7);`
- head line 157 (base 157): `let rows = [TaskSummary { id: bytes::Bytes::copy_from_slice(id.as_bytes()), ..Default::default() }];`
- head line 158 (base 158): `assert_eq!(start_after(&rows, None).unwrap(), 0);`
- head line 159 (base 159): `assert_eq!(start_after(&rows, Some(&id.to_string())).unwrap(), 1);`
- head line 160 (base 160): `assert!(start_after(&rows, Some(&Uuid::from_u128(8).to_string())).is_err());`
- head line 161 (base 161): `}`
- head line 164 (base 164): `fn a_summary_row_reads_as_the_board_projects_it() {`
- head line 165 (base 165): `let id = Uuid::from_u128(7);`
- head line 166 (base 166): `let row = TaskSummary {`
- head line 167 (base 167): `id: bytes::Bytes::copy_from_slice(id.as_bytes()), key: "ov-7".into(), title: "Seven".into(),`
- head line 168 (base 168): `status: TaskStatus::InReview as i32, status_since: 12, rank: 3, agent: "codex".into(), resource_vers`
- head line 169 (base 169): `};`
- head line 170 (base 170): `let json = summary_json(&row);`
- head line 171 (base 171): `assert_eq!(json, json!({ "id": id.to_string(), "key": "ov-7", "title": "Seven", "status": "in_review`
- head line 172 (base 172): `let ticket = crate::glacier_board::ticket(&json, 0, None).unwrap();`

Lost in `crates/client/src/session/link.rs`:

- head line 58 (base 58): `fn poll_read(`
- head line 59 (base 59): `mut self: std::pin::Pin<&mut Self>,`
- head line 60 (base 60): `cx: &mut std::task::Context<'_>,`
- head line 61 (base 61): `buf: &mut tokio::io::ReadBuf<'_>,`
- head line 62 (base 62): `) -> std::task::Poll<std::io::Result<()>> {`
- head line 63 (base 63): `std::pin::Pin::new(&mut self.inner).poll_read(cx, buf)`
- head line 64 (base 64): `}`
- head line 68 (base 68): `fn drop(&mut self) {`
- head line 69 (base 69): `self.task.abort();`
- head line 70 (base 70): `}`
- head line 80 (base 80): `fn poll_read(`
- head line 81 (base 81): `mut self: std::pin::Pin<&mut Self>,`
- head line 82 (base 82): `cx: &mut std::task::Context<'_>,`
- head line 83 (base 83): `buf: &mut tokio::io::ReadBuf<'_>,`
- head line 84 (base 84): `) -> std::task::Poll<std::io::Result<()>> {`
- head line 85 (base 85): `let before = buf.filled().len();`
- head line 86 (base 86): `let polled = std::pin::Pin::new(&mut self.inner).poll_read(cx, buf);`
- head line 87 (base 87): `if let std::task::Poll::Ready(Ok(())) = polled {`
- head line 88 (base 88): `if buf.filled().len() == before && self.lost.load(std::sync::atomic::Ordering::SeqCst) {`
- head line 89 (base 89): `return std::task::Poll::Ready(Err(std::io::Error::new(`
- head line 90 (base 90): `std::io::ErrorKind::ConnectionReset,`
- head line 91 (base 91): `"lost the connection to this agent",`
- head line 92 (base 92): `)));`
- head line 93 (base 93): `}`
- head line 95 (base 95): `polled`
- head line 96 (base 96): `}`
- head line 100 (base 100): `pub(crate) fn watch_request(workspace: Uuid, item: &str) -> farcooler_protocol::v1::Request {`
- head line 101 (base 101): `let mut r = farcooler_transport::request("workflow.watch");`
- head line 102 (base 102): `r.target_resource_id = Some(bytes::Bytes::copy_from_slice(workspace.as_bytes()));`
- head line 103 (base 103): `r.payload = Some(request::Payload::WorkflowCommand(farcooler_protocol::v1::WorkflowCommand {`
- head line 104 (base 104): `schema: 1,`
- head line 105 (base 105): `json: serde_json::json!({ "item": item }).to_string(),`
- head line 106 (base 106): `}));`
- head line 107 (base 107): `r`
- head line 108 (base 108): `}`
- head line 480 (base 480): `pub async fn subscribe(`
- head line 481 (base 481): `&self,`
- head line 482 (base 482): `sink: EventSink,`
- head line 483 (base 483): `) -> Result<farcooler_transport::rt::Task<()>, SessionError> {`
- head line 487 (base 487): `*self.events.lock().unwrap_or_else(|p| p.into_inner()) = Some(std::sync::Arc::clone(&sink));`

Lost in `crates/client/src/session/members.rs`:

- head line 10 (base 10): `pub async fn members(&self) -> Result<farcooler_protocol::v1::MemberList, SessionError> {`
- head line 11 (base 11): `require(self.capabilities(), farcooler_protocol::capability::REPRESENTATIVES, "member.list")?;`
- head line 12 (base 12): `let required = vec![farcooler_protocol::capability::REPRESENTATIVES.to_string()];`
- head line 13 (base 13): `match self.value_requiring("member.list", None, None, required).await? {`
- head line 14 (base 14): `result::Value::MemberList(list) => Ok(list),`
- head line 17 (base 17): `}`
- head line 23 (base 23): `pub async fn set_own_login(&self, harness: &str, on: bool) -> Result<farcooler_protocol::v1::MemberL`
- head line 24 (base 24): `require(self.capabilities(), farcooler_protocol::capability::MEMBER_OWN_LOGINS, "member.set_own_logi`
- head line 25 (base 25): `let required = vec![farcooler_protocol::capability::MEMBER_OWN_LOGINS.to_string()];`
- head line 26 (base 26): `let payload = request::Payload::MemberOwnLoginSet(farcooler_protocol::v1::MemberOwnLoginSet { harnes`
- head line 27 (base 27): `match self.value_requiring("member.set_own_login", None, Some(payload), required).await? {`
- head line 28 (base 28): `result::Value::MemberList(list) => Ok(list),`
- head line 31 (base 31): `}`
- head line 36 (base 36): `pub async fn set_role(&self, handle: &str, role: &str) -> Result<farcooler_protocol::v1::MemberList,`
- head line 37 (base 37): `require(self.capabilities(), farcooler_protocol::capability::MEMBER_ROLES, "member.set_role")?;`
- head line 38 (base 38): `let required = vec![farcooler_protocol::capability::MEMBER_ROLES.to_string()];`
- head line 39 (base 39): `let payload = request::Payload::MemberSetRole(farcooler_protocol::v1::MemberSetRole { handle: handle`
- head line 40 (base 40): `match self.value_requiring("member.set_role", None, Some(payload), required).await? {`
- head line 41 (base 41): `result::Value::MemberList(list) => Ok(list),`
- head line 44 (base 44): `}`
- head line 51 (base 51): `pub async fn start_rep(`
- head line 52 (base 52): `&self,`
- head line 53 (base 53): `workspace: Uuid,`
- head line 54 (base 54): `handle: &str,`
- head line 55 (base 55): `) -> Result<farcooler_protocol::v1::RepStarted, SessionError> {`
- head line 56 (base 56): `require(self.capabilities(), farcooler_protocol::capability::REPRESENTATIVES, "rep.start")?;`
- head line 57 (base 57): `let required = vec![farcooler_protocol::capability::REPRESENTATIVES.to_string()];`
- head line 58 (base 58): `let payload = request::Payload::RepStart(farcooler_protocol::v1::RepStart {`
- head line 59 (base 59): `workspace_id: bytes::Bytes::copy_from_slice(workspace.as_bytes()),`
- head line 60 (base 60): `handle: handle.to_string(),`
- head line 61 (base 61): `harness: String::new(),`
- head line 62 (base 62): `});`
- head line 63 (base 63): `match self.value_requiring("rep.start", None, Some(payload), required).await? {`
- head line 64 (base 64): `result::Value::RepStarted(started) => Ok(started),`
- head line 67 (base 67): `}`

Lost in `crates/client/src/session/notice_task.rs`:

- head line 10 (base 10): `pub(super) fn notice_task_of(t: &Terminal) -> Option<String> {`
- head line 11 (base 11): `t.notice_task_id`
- head line 12 (base 12): `.as_deref()`
- head line 13 (base 13): `.and_then(|b| Uuid::from_slice(b).ok())`
- head line 14 (base 14): `.filter(|u| !u.is_nil())`
- head line 15 (base 15): `.map(|u| u.to_string())`
- head line 16 (base 16): `}`
- head line 24 (base 24): `fn a_pane_names_the_task_its_notices_fold_into_or_nothing() {`
- head line 25 (base 25): `let task = uuid::Uuid::now_v7();`
- head line 26 (base 26): `let pane = |notice_task_id| farcooler_protocol::v1::Terminal { notice_task_id, ..Default::default() `
- head line 27 (base 27): `let terminals = [`
- head line 28 (base 28): `pane(Some(bytes::Bytes::copy_from_slice(task.as_bytes()))),`
- head line 29 (base 29): `pane(None),`
- head line 30 (base 30): `pane(Some(bytes::Bytes::from_static(&[0; 16]))),`
- head line 31 (base 31): `pane(Some(bytes::Bytes::from_static(b"short"))),`
- head line 32 (base 32): `];`
- head line 33 (base 33): `let w = farcooler_protocol::v1::Worktree::default();`
- head line 34 (base 34): `let row = serde_json::json!({ "terminals": [{}, {}, {}, {}] });`
- head line 35 (base 35): `let row = super::super::with_workspaces(row, &w, &terminals, &[]);`
- head line 36 (base 36): `assert_eq!(row["terminals"][0]["noticeTaskId"], task.to_string(), "{row}");`
- head line 37 (base 37): `for n in 1..4 {`
- head line 38 (base 38): `assert_eq!(row["terminals"][n]["noticeTaskId"], serde_json::json!(null), "{n}: {row}");`
- head line 40 (base 40): `}`

Lost in `crates/client/src/session/plan.rs`:

- head line 10 (base 10): `pub async fn plan(&self, workspace: Uuid) -> Result<farcooler_protocol::v1::Plan, SessionError> {`
- head line 11 (base 11): `require(self.capabilities(), farcooler_protocol::capability::BOARD_PLAN, "plan.get")?;`
- head line 12 (base 12): `let mut pages = crate::plan_pages::PlanPages::overview(bytes::Bytes::copy_from_slice(workspace.as_by`
- head line 14 (base 14): `let payload = request::Payload::PlanGet(pages.request());`
- head line 15 (base 15): `match self.value("plan.get", None, Some(payload)).await? {`
- head line 17 (base 17): `if let Some(plan) = pages.push(page)? {`
- head line 18 (base 18): `return Ok(plan);`
- head line 24 (base 24): `}`
- head line 70 (base 70): `pub async fn plan_with_workflow(&self, workspace: Uuid) -> Result<serde_json::Value, SessionError> {`
- head line 71 (base 71): `let plan = self.plan(workspace).await?;`
- head line 72 (base 72): `let read = self.can(farcooler_protocol::capability::WORKFLOW_COMMANDS).then_some(async {`
- head line 73 (base 73): `let mut pages = crate::plan_json::WorkflowPlanPages::new(workspace);`
- head line 75 (base 75): `let reply = self.start_request(pages.request())?.value().await?;`
- head line 76 (base 76): `if let Some(state) = pages.push(reply)? {`
- head line 77 (base 77): `break Ok(state);`
- head line 80 (base 80): `});`
- head line 81 (base 81): `crate::plan_json::with_workflow_state(&plan, workspace, read).await`
- head line 82 (base 82): `}`
- head line 88 (base 88): `pub async fn keep_ruling(&self, ruling: Uuid) -> Result<(), SessionError> {`
- head line 90 (base 90): `require(self.capabilities(), farcooler_protocol::capability::BOARD_RULING_ACTIONS, "ruling.set")?;`
- head line 91 (base 91): `let payload = request::Payload::RulingSet(RulingSet {`
- head line 92 (base 92): `ruling_id: bytes::Bytes::copy_from_slice(ruling.as_bytes()),`
- head line 93 (base 93): `state: BoardRulingState::Confirmed as i32,`
- head line 94 (base 94): `note: None,`
- head line 95 (base 95): `actor: "user".into(),`
- head line 96 (base 96): `sha: None,`
- head line 97 (base 97): `});`
- head line 98 (base 98): `match self.value("ruling.set", None, Some(payload)).await? {`
- head line 99 (base 99): `result::Value::BoardRuling(_) => Ok(()),`
- head line 102 (base 102): `}`
- head line 124 (base 124): `pub async fn keep_all_rulings(&self, workspace: Uuid) -> Result<usize, SessionError> {`
- head line 125 (base 125): `require(self.capabilities(), farcooler_protocol::capability::BOARD_RULING_ACTIONS, "ruling.keep_all"`
- head line 126 (base 126): `let payload = request::Payload::RulingKeepAll(farcooler_protocol::v1::RulingKeepAll {`
- head line 127 (base 127): `workspace_id: bytes::Bytes::copy_from_slice(workspace.as_bytes()),`
- head line 128 (base 128): `actor: "user".into(),`
- head line 129 (base 129): `});`
- head line 130 (base 130): `match self.value("ruling.keep_all", None, Some(payload)).await? {`
- head line 131 (base 131): `result::Value::RulingsKept(k) => Ok(k.rulings.len()),`
- head line 134 (base 134): `}`
- head line 157 (base 157): `pub async fn plan_events(`

Lost in `crates/client/src/session/pr_actions.rs`:

- head line 23 (base 23): `pub async fn pr_action(&self, method: &str, args: &Value) -> Result<Value, SessionError> {`
- head line 24 (base 24): `require(self.capabilities(), PR_ACTIONS, method)?;`
- head line 25 (base 25): `let id = |key: &str| -> Result<bytes::Bytes, SessionError> {`
- head line 26 (base 26): `args.get(key)`
- head line 27 (base 27): `.and_then(|v| v.as_str())`
- head line 28 (base 28): `.and_then(|s| s.parse::<Uuid>().ok())`
- head line 29 (base 29): `.map(|u| bytes::Bytes::copy_from_slice(u.as_bytes()))`
- head line 30 (base 30): `.ok_or_else(|| SessionError::Protocol(format!("{method} needs a {key}")))`
- head line 31 (base 31): `};`
- head line 32 (base 32): `if method == "pr.ready" {`
- head line 33 (base 33): `let pr_number = args.get("pr_number").and_then(|v| v.as_u64()).unwrap_or(0) as u32;`
- head line 34 (base 34): `let payload = request::Payload::PrReady(pb::PrReady { task_id: id("task")?, pr_number });`
- head line 35 (base 35): `return match self.value("pr.ready", None, Some(payload)).await? {`
- head line 39 (base 39): `}`
- head line 40 (base 40): `let body = args.get("body").and_then(|v| v.as_str()).unwrap_or_default().to_string();`
- head line 41 (base 41): `let send = args.get("send").and_then(|v| v.as_bool()).unwrap_or(false);`
- head line 43 (base 43): `let note_id = args.get("note_id").and_then(|v| v.as_str()).and_then(|s| s.parse::<Uuid>().ok());`
- head line 44 (base 44): `let note_id = note_id.map(|u| bytes::Bytes::copy_from_slice(u.as_bytes())).unwrap_or_default();`
- head line 45 (base 45): `let digest = args.get("digest").and_then(|v| v.as_str()).unwrap_or_default().to_string();`
- head line 46 (base 46): `let payload = request::Payload::PrThreadReply(pb::PrThreadReply { task_id: id("task")?, body, send, `
- head line 47 (base 47): `match self.value("pr.thread_reply", None, Some(payload)).await? {`
- head line 51 (base 51): `}`
- head line 55 (base 55): `pub(crate) fn ready_json(r: &pb::PrReadied) -> Value {`
- head line 56 (base 56): `json!({ "number": r.number, "url": r.url, "already_ready": r.already_ready })`
- head line 57 (base 57): `}`
- head line 60 (base 60): `pub(crate) fn reply_json(r: &pb::PrThreadReplied) -> Value {`
- head line 61 (base 61): `let note_id = Uuid::from_slice(&r.note_id).map(|u| u.to_string()).unwrap_or_default();`
- head line 62 (base 62): `json!({`
- head line 63 (base 63): `"repository": r.repository, "number": r.number, "login": r.login,`
- head line 64 (base 64): `"sent": r.sent, "in_thread": r.in_thread, "note_id": note_id, "digest": r.digest,`
- head line 66 (base 66): `}`
- head line 76 (base 76): `fn the_answers_are_the_bytes_the_phones_read() {`
- head line 77 (base 77): `let ready = ready_json(&pb::PrReadied { number: 31, url: "https://github.com/acme/app/pull/31".into(`
- head line 78 (base 78): `let preview = reply_json(&pb::PrThreadReplied {`
- head line 79 (base 79): `repository: "acme/billing".into(),`
- head line 80 (base 80): `number: 213,`
- head line 81 (base 81): `login: "e-liang".into(),`
- head line 82 (base 82): `sent: false,`
- head line 83 (base 83): `in_thread: true,`
- head line 84 (base 84): `note_id: bytes::Bytes::copy_from_slice(Uuid::from_u128(0x0100_0000_0000_7000_8000_0000_0000_0015).as`

Lost in `crates/client/src/session/results.rs`:

- head line 5 (base 5): `pub(super) fn wrong(expected: &'static str, got: &result::Value) -> SessionError {`
- head line 6 (base 6): `SessionError::WrongResult { expected, got: variant_name(got) }`
- head line 7 (base 7): `}`
- head line 9 (base 9): `fn variant_name(value: &result::Value) -> &'static str {`
- head line 10 (base 10): `match value {`
- head line 18 (base 18): `result::Value::Worktree(_) => "worktree",`
- head line 75 (base 75): `result::Value::TerminalTold(_) => "terminal_told",`
- head line 98 (base 98): `}`

Lost in `crates/client/src/session/rows.rs`:

- head line 11 (base 11): `pub async fn agent_rows(`
- head line 12 (base 12): `&self,`
- head line 13 (base 13): `terminal: Uuid,`
- head line 14 (base 14): `before: Option<u64>,`
- head line 15 (base 15): `limit: u32,`
- head line 16 (base 16): `agent: Option<&str>,`
- head line 17 (base 17): `) -> Result<farcooler_protocol::v1::AgentRowPage, SessionError> {`
- head line 18 (base 18): `let required = self.rows_required(agent, "agent.rows")?;`
- head line 19 (base 19): `let payload = request::Payload::AgentRowsPage(farcooler_protocol::v1::AgentRowsPage {`
- head line 20 (base 20): `terminal_id: bytes::Bytes::copy_from_slice(terminal.as_bytes()),`
- head line 21 (base 21): `before,`
- head line 22 (base 22): `limit,`
- head line 23 (base 23): `hint_rows: true,`
- head line 24 (base 24): `agent_id: agent.unwrap_or_default().to_string(),`
- head line 25 (base 25): `});`
- head line 26 (base 26): `match self.value_requiring("agent.rows", None, Some(payload), required).await? {`
- head line 27 (base 27): `result::Value::AgentRowPage(page) => Ok(page),`
- head line 28 (base 28): `other => Err(wrong("agent_row_page", &other)),`
- head line 30 (base 30): `}`
- head line 35 (base 35): `pub async fn agent_rows_follow(`
- head line 36 (base 36): `&self,`
- head line 37 (base 37): `terminal: Uuid,`
- head line 38 (base 38): `epoch: u64,`
- head line 39 (base 39): `after_rev: u64,`
- head line 40 (base 40): `wait_ms: u32,`
- head line 41 (base 41): `agent: Option<&str>,`
- head line 42 (base 42): `) -> Result<farcooler_protocol::v1::AgentRowChanges, SessionError> {`
- head line 43 (base 43): `let required = self.rows_required(agent, "agent.rows_follow")?;`
- head line 44 (base 44): `let payload = request::Payload::AgentRowsFollow(farcooler_protocol::v1::AgentRowsFollow {`
- head line 45 (base 45): `terminal_id: bytes::Bytes::copy_from_slice(terminal.as_bytes()),`
- head line 46 (base 46): `epoch,`
- head line 47 (base 47): `after_rev,`
- head line 48 (base 48): `wait_ms,`
- head line 49 (base 49): `hint_rows: true,`
- head line 50 (base 50): `agent_id: agent.unwrap_or_default().to_string(),`
- head line 51 (base 51): `});`
- head line 52 (base 52): `match self.value_requiring("agent.rows_follow", None, Some(payload), required).await? {`
- head line 53 (base 53): `result::Value::AgentRowChanges(changes) => Ok(changes),`
- head line 54 (base 54): `other => Err(wrong("agent_row_changes", &other)),`
- head line 56 (base 56): `}`

Lost in `crates/client/src/session/step_up.rs`:

- head line 44 (base 44): `pub(super) fn build(method: &str, args: &serde_json::Value) -> Result<farcooler_protocol::v1::Reques`
- head line 45 (base 45): `let text = |key: &str| args.get(key).and_then(|v| v.as_str()).map(str::trim).unwrap_or_default().to_`
- head line 46 (base 46): `let flag = |key: &str| args.get(key).and_then(|v| v.as_bool()).unwrap_or(false);`
- head line 47 (base 47): `let need = |key: &str| match text(key) {`
- head line 48 (base 48): `value if value.is_empty() => Err(SessionError::Protocol(format!("{method} needs a {key}"))),`
- head line 49 (base 49): `value => Ok(value),`
- head line 50 (base 50): `};`
- head line 51 (base 51): `let mut target = None;`
- head line 52 (base 52): `let payload = match method {`
- head line 53 (base 53): `"ceremony.authority" => request::Payload::CeremonyAuthority(farcooler_protocol::v1::CeremonyAuthorit`
- head line 55 (base 55): `client_id: need("clientId")?,`
- head line 56 (base 56): `with_added: flag("withAdded"),`
- head line 58 (base 58): `"client.enroll" => enroll_payload(`
- head line 59 (base 59): `&need("publicKey")?,`
- head line 60 (base 60): `&text("label"),`
- head line 61 (base 61): `&need("clientId")?,`
- head line 62 (base 62): `&need("scope")?,`
- head line 63 (base 63): `flag("shellAccess"),`
- head line 64 (base 64): `flag("forTeammate"),`
- head line 65 (base 65): `teammate_bind(args),`
- head line 66 (base 66): `&text("model"),`
- head line 69 (base 69): `handle: need("handle")?,`
- head line 70 (base 70): `access: need("access")?,`
- head line 73 (base 73): `client_id: need("clientId")?,`
- head line 75 (base 75): `cap: text("cap"),`
- head line 78 (base 78): `request::Payload::ClientApproveStepUp(farcooler_protocol::v1::ClientApproveStepUp { client_id: need(`
- head line 86 (base 86): `let task = need("task")?.parse::<uuid::Uuid>().map_err(|_| SessionError::Protocol("task.note needs a`
- head line 87 (base 87): `if text("kind") != "answer" {`
- head line 88 (base 88): `return Err(SessionError::Protocol("a signed task.note is an answer, and only an answer".into()));`
- head line 89 (base 89): `}`
- head line 90 (base 90): `need("body")?;`
- head line 91 (base 91): `let body = args.get("body").and_then(|v| v.as_str()).unwrap_or_default();`
- head line 92 (base 92): `target = Some(task);`
- head line 93 (base 93): `request::Payload::TaskNoteAppend(crate::session::task_note_append(task, farcooler_protocol::v1::Task`
- head line 95 (base 95): `other => return Err(SessionError::Protocol(format!("{other} takes no step-up from an app"))),`
- head line 97 (base 97): `let mut built = farcooler_transport::request(method);`
- head line 98 (base 98): `if let Some(task) = target {`
- head line 99 (base 99): `built.target_resource_id = Some(bytes::Bytes::copy_from_slice(task.as_bytes()));`
- head line 100 (base 100): `}`
- head line 101 (base 101): `built.required_capabilities = vec![farcooler_protocol::capability::STEP_UP.to_string()];`

Lost in `crates/client/src/session/teammate.rs`:

- head line 72 (base 72): `pub fn json(&self) -> Value {`
- head line 73 (base 73): `match self {`
- head line 74 (base 74): `Self::Written => json!({ "outcome": "written" }),`
- head line 75 (base 75): `Self::NeedsAdmin => json!({ "outcome": "needs_admin" }),`
- head line 79 (base 79): `Self::NotAdded { still_there } => json!({ "outcome": "not_added", "stillThere": still_there }),`
- head line 83 (base 83): `}`
- head line 90 (base 90): `pub fn may_administer(&self) -> bool {`
- head line 91 (base 91): `!matches!(self.granted_scope(), "read" | "control")`
- head line 92 (base 92): `}`
- head line 96 (base 96): `pub async fn enroll_teammate(&self, device: &TeammateDevice<'_>, member: &TeammateMember<'_>) -> Tea`
- head line 98 (base 98): `if !self.may_administer() {`
- head line 99 (base 99): `return TeammateOutcome::NeedsAdmin;`
- head line 100 (base 100): `}`
- head line 103 (base 103): `let serves = |c: &str| self.can(c);`
- head line 104 (base 104): `if !serves(cap::ENROLLMENT) || !serves(cap::REPRESENTATIVES) || !serves(cap::MEMBER_ACCOUNTS) {`
- head line 105 (base 105): `return TeammateOutcome::TooOld;`
- head line 106 (base 106): `}`
- head line 107 (base 107): `let Ok(people) = self.members().await else { return TeammateOutcome::CouldNotRead };`
- head line 108 (base 108): `let holder = people.members.iter().find(|m| m.client_ids.iter().any(|d| d == device.client_id));`
- head line 109 (base 109): `if holder.is_some_and(|h| !h.account.is_empty() && h.account != member.account) {`
- head line 110 (base 110): `return TeammateOutcome::SomeoneElses;`
- head line 111 (base 111): `}`
- head line 113 (base 113): `if self.write_for_teammate(device).await.is_err() {`
- head line 114 (base 114): `return self.take_off(device.client_id, |still_there| TeammateOutcome::NotAdded { still_there }).awai`
- head line 115 (base 115): `}`
- head line 117 (base 117): `let mut bound = self.bind(device.client_id, member, holder, &people).await;`
- head line 122 (base 122): `let mut fresh_holder = None;`
- head line 123 (base 123): `if matches!(&bound, Err(SessionError::Refused { what, .. }) if what == "devices_changed") {`
- head line 124 (base 124): `if let Ok(again) = self.members().await {`
- head line 125 (base 125): `fresh_holder = again.members.iter().find(|m| m.client_ids.iter().any(|d| d == device.client_id)).clo`
- head line 126 (base 126): `if fresh_holder.as_ref().is_some_and(|h| !h.account.is_empty() && h.account != member.account) {`
- head line 128 (base 128): `}`
- head line 129 (base 129): `bound = self.bind(device.client_id, member, fresh_holder.as_ref(), &again).await;`
- head line 131 (base 131): `}`
- head line 132 (base 132): `if bound.is_err() {`
- head line 135 (base 135): `if holder.is_some() || fresh_holder.is_some() {`
- head line 137 (base 137): `}`
- head line 138 (base 138): `return self.take_off(device.client_id, |still_there| TeammateOutcome::NotRecorded { still_there }).a`
- head line 139 (base 139): `}`
- head line 140 (base 140): `TeammateOutcome::Written`

Lost in `crates/client/src/session/terminal_ids.rs`:

- head line 11 (base 11): `pub(super) fn with_draft_hold(t: &Terminal, mut row: serde_json::Value) -> serde_json::Value {`
- head line 12 (base 12): `if let (Some(hold), Some(row)) = (&t.draft_hold, row.as_object_mut()) {`
- head line 14 (base 14): `}`
- head line 15 (base 15): `row`
- head line 16 (base 16): `}`
- head line 25 (base 25): `pub(super) fn task_of(t: &Terminal) -> Option<String> {`
- head line 26 (base 26): `t.task_id.as_deref().and_then(|b| Uuid::from_slice(b).ok()).map(|u| u.to_string())`
- head line 27 (base 27): `}`
- head line 32 (base 32): `pub(super) fn split_of(t: &Terminal) -> Option<String> {`
- head line 33 (base 33): `t.split_of.as_deref().and_then(|b| Uuid::from_slice(b).ok()).map(|u| u.to_string())`
- head line 34 (base 34): `}`

Lost in `crates/client/src/session/terminal_json.rs`:

- head line 7 (base 7): `pub(super) fn terminal_json(t: &farcooler_protocol::v1::Terminal) -> serde_json::Value {`
- head line 8 (base 8): `let mut row = with_draft_hold(t, json!({`
- head line 9 (base 9): `"id": uuid_of(&t.id).to_string(),`
- head line 10 (base 10): `"short": short(&t.id),`
- head line 11 (base 11): `"title": t.title,`
- head line 12 (base 12): `"preset": if t.current_command.is_empty() { t.command_preset.clone() } else { t.current_command.clon`
- head line 16 (base 16): `"program": t.command_preset,`
- head line 17 (base 17): `"runningAgent": t.running_agent,`
- head line 18 (base 18): `"state": terminal_label(t.state()),`
- head line 19 (base 19): `"activity": activity_label(t.activity),`
- head line 20 (base 20): `"activitySince": activity_since(t),`
- head line 23 (base 23): `"exitCode": t.exit_status.as_ref().and_then(|e| e.code),`
- head line 24 (base 24): `"exitSignal": t.exit_status.as_ref().and_then(|e| e.signal),`
- head line 25 (base 25): `"turnStartedAt": turn_started_at(t),`
- head line 26 (base 26): `"blockedQuestion": t.blocked_question.clone(),`
- head line 32 (base 32): `"feed": t.feed.clone(),`
- head line 41 (base 41): `"said": t.said.clone(),`
- head line 47 (base 47): `"subagents": t.subagents.clone(),`
- head line 56 (base 56): `"glyph": t.glyph.clone(),`
- head line 57 (base 57): `"headline": t.headline.clone(),`
- head line 58 (base 58): `"line": t.line.clone(),`
- head line 59 (base 59): `"rank": t.rank,`
- head line 71 (base 71): `"planDone": t.plan_done,`
- head line 72 (base 72): `"planTotal": t.plan_total,`
- head line 87 (base 87): `"activityTrace": (!t.activity_trace.is_empty())`
- head line 94 (base 94): `"turnFailed": t.turn_failed,`
- head line 95 (base 95): `"epoch": t.epoch,`
- head line 96 (base 96): `"paneMode": pane_mode_label(t.pane_mode),`
- head line 97 (base 97): `"agentSessionId": t.agent_session_id.clone(),`
- head line 104 (base 104): `"taskId": task_of(t),`
- head line 109 (base 109): `row["claudeLogin"] = claude_login_json(t);`
- head line 114 (base 114): `row["subagentsRunning"] = json!(t.subagents_running);`
- head line 115 (base 115): `row["subagentIds"] = json!(t.subagent_ids);`
- head line 116 (base 116): `row`
- head line 117 (base 117): `}`
- head line 120 (base 120): `pub(super) fn claude_login_json(t: &farcooler_protocol::v1::Terminal) -> serde_json::Value {`
- head line 121 (base 121): `match &t.claude_login {`
- head line 122 (base 122): `Some(login) => json!({ "handle": login.handle, "name": login.name, "owner": login.owner }),`
- head line 123 (base 123): `None => serde_json::Value::Null,`
- head line 125 (base 125): `}`

Lost in `crates/client/src/session/terminal_writer.rs`:

- head line 14 (base 14): `pub fn start_terminal_input(`
- head line 15 (base 15): `&self,`
- head line 16 (base 16): `method: &str,`
- head line 17 (base 17): `terminal: Uuid,`
- head line 18 (base 18): `payload: request::Payload,`
- head line 19 (base 19): `generation: Option<u64>,`
- head line 20 (base 20): `) -> Result<Pending, SessionError> {`
- head line 21 (base 21): `let mut req = farcooler_transport::request(method);`
- head line 22 (base 22): `req.target_resource_id = Some(bytes::Bytes::copy_from_slice(terminal.as_bytes()));`
- head line 23 (base 23): `req.payload = Some(payload);`
- head line 24 (base 24): `req.expected_lease_generation = generation;`
- head line 25 (base 25): `self.start_request(req)`
- head line 26 (base 26): `}`

Lost in `crates/client/src/session/web_board.rs`:

- head line 10 (base 10): `pub async fn web_board(&self, workspace: Uuid, repository: Uuid) -> Result<Value, SessionError> {`
- head line 11 (base 11): `require(self.capabilities(), capability::WORKSTREAMS, "task.list")?;`
- head line 12 (base 12): `let board = self.tasks(repository, Some(workspace)).await?;`
- head line 13 (base 13): `Ok(web_board::board(&board, self.granted_scope()))`
- head line 14 (base 14): `}`
- head line 18 (base 18): `pub async fn web_ticket_index(&self) -> Result<Index, SessionError> {`
- head line 19 (base 19): `require(self.capabilities(), capability::WORKSTREAMS, "task.list")?;`
- head line 20 (base 20): `let mut boards = Vec::new();`
- head line 21 (base 21): `let mut refusal = None;`
- head line 22 (base 22): `for workspace in self.workspaces().await? {`
- head line 24 (base 24): `(Uuid::from_slice(&workspace.id), Uuid::from_slice(&workspace.repository_id))`
- head line 28 (base 28): `match self.tasks(repository, Some(id)).await {`
- head line 29 (base 29): `Ok(board) => boards.push((id.to_string(), board)),`
- head line 30 (base 30): `Err(e) => refusal = Some(e),`
- head line 33 (base 33): `match refusal {`
- head line 34 (base 34): `Some(e) if boards.is_empty() => Err(e),`
- head line 35 (base 35): `_ => Ok(Index::from_boards(boards)),`
- head line 37 (base 37): `}`
- head line 39 (base 39): `pub async fn web_ticket(&self, workspace: Uuid, id: Uuid) -> Result<Value, SessionError> {`
- head line 40 (base 40): `let (detail, terminals, trees) = tokio::try_join!(`
- head line 41 (base 41): `self.task_record(id), self.terminals(), self.worktrees(),`
- head line 43 (base 43): `let task = on_board(&detail, workspace)?;`
- head line 44 (base 44): `let value = crate::tasks_json::task_json(task, super::now_millis());`
- head line 45 (base 45): `let destinations = web_board::destinations(task, &terminals, &trees);`
- head line 46 (base 46): `let mut ticket = web_board::ticket(&value, self.granted_scope(), self.can(capability::BOARD_READS),`
- head line 47 (base 47): `destinations);`
- head line 48 (base 48): `ticket["review"] = crate::web_review::links(self.granted_scope(), destinations.1.is_some(),`
- head line 49 (base 49): `self.can(capability::WORKTREE_FILES), self.can(capability::CHANGES));`
- head line 50 (base 50): `Ok(ticket)`
- head line 51 (base 51): `}`
- head line 53 (base 53): `pub async fn web_board_intent(&self, workspace: Uuid, intent: Intent) -> Result<(), SessionError> {`
- head line 54 (base 54): `if !web_board::can_write(self.granted_scope()) {`
- head line 55 (base 55): `return Err(refused(ErrorCode::ScopeDenied));`
- head line 56 (base 56): `}`
- head line 57 (base 57): `let Intent::Mark { task, through } = intent;`
- head line 58 (base 58): `let raise = match task {`
- head line 59 (base 59): `Some(task) => MarkRead { opened: vec![(task, through)], floor_ms: None },`
- head line 62 (base 62): `self.mark_read(workspace, raise).await?;`
- head line 63 (base 63): `Ok(())`
- head line 64 (base 64): `}`

Lost in `crates/client/src/session/web_review.rs`:

- head line 16 (base 16): `pub async fn web_review(`
- head line 17 (base 17): `&self,`
- head line 18 (base 18): `workspace: Uuid,`
- head line 19 (base 19): `ticket: Uuid,`
- head line 20 (base 20): `request: Request,`
- head line 21 (base 21): `) -> Result<Value, SessionError> {`
- head line 23 (base 23): `let scope = self.granted_scope();`
- head line 24 (base 24): `if !web_board::can_write(scope) {`
- head line 25 (base 25): `return Err(refused(ErrorCode::ScopeDenied, ""));`
- head line 26 (base 26): `}`
- head line 28 (base 28): `tokio::try_join!(self.task_record(ticket), self.terminals(), self.worktrees(),)?;`
- head line 29 (base 29): `let task = on_board(&detail, workspace)?;`
- head line 30 (base 30): `let (_, tree) = web_board::destinations(task, &terminals, &trees);`
- head line 31 (base 31): `let tree = tree.ok_or_else(|| refused(ErrorCode::NotFound, "review_worktree"))?;`
- head line 32 (base 32): `let key = task.key.clone();`
- head line 33 (base 33): `let place = FilesPlace::Worktree(tree);`
- head line 34 (base 34): `match request {`
- head line 35 (base 35): `Request::Directory { path } => Ok(web_review::files(`
- head line 36 (base 36): `&self.list_dir(&place, &path).await?,`
- head line 37 (base 37): `true,`
- head line 39 (base 39): `Request::File { path } => Ok(web_review::files(`
- head line 40 (base 40): `&self.read_file(&place, &path).await?,`
- head line 44 (base 44): `if candidate.is_empty() {`
- head line 46 (base 46): `}`
- head line 47 (base 47): `let changes = self.change_set_record(tree, true).await?;`
- head line 48 (base 48): `check_candidate(&Candidate::new(`
- head line 49 (base 49): `tree,`
- head line 50 (base 50): `&changes,`
- head line 51 (base 51): `Position {`
- head line 52 (base 52): `candidate,`
- head line 53 (base 53): `..Position::default()`
- head line 54 (base 54): `},`
- head line 55 (base 55): `))?;`
- head line 63 (base 63): `let changes = self.change_set_record(tree, true).await?;`
- head line 64 (base 64): `let view = Candidate::new(tree, &changes, position.clone());`
- head line 65 (base 65): `if edit.is_some() {`
- head line 66 (base 66): `if position.candidate.is_empty() || position.file != view.position.file {`
- head line 68 (base 68): `}`
- head line 69 (base 69): `check_candidate(&view)?;`
- head line 70 (base 70): `}`

Lost in `crates/client/src/session/workflow.rs`:

- head line 41 (base 41): `fn invalid(message: impl Into<String>) -> SessionError { SessionError::Protocol(message.into()) }`
- head line 44 (base 44): `pub fn validate(&self) -> Result<wire::Action, SessionError> {`
- head line 45 (base 45): `if self.schema != 1 { return Err(invalid("unsupported prepared workflow schema")); }`
- head line 46 (base 46): `let action = wire::parse(&self.json).map_err(invalid)?;`
- head line 47 (base 47): `match action {`
- head line 48 (base 48): `wire::Action::Approve { .. } | wire::Action::Review { .. } | wire::Action::Cancel { .. } => Ok(actio`
- head line 49 (base 49): `_ => Err(invalid("invalid prepared workflow action")),`
- head line 51 (base 51): `}`
- head line 53 (base 53): `fn stale() -> SessionError {`
- head line 54 (base 54): `SessionError::Refused { code: farcooler_protocol::v1::ErrorCode::ResourceConflict as i32,`
- head line 55 (base 55): `retryable: false, message: "Workflow action is stale; inspect a fresh snapshot".into(), what: "workf`
- head line 56 (base 56): `}`
- head line 58 (base 58): `fn project(state: &State, context: &WorkflowContext, style: Style) -> Result<Presentation, SessionEr`
- head line 59 (base 59): `let mut view = cards::project(state, &context.capabilities, style).map_err(|e| invalid(format!("work`
- head line 60 (base 60): `if context.binding.is_empty() { return Err(invalid("missing workflow admission binding")); }`
- head line 61 (base 61): `for card in &mut view.runs { for action in &mut card.actions {`
- head line 62 (base 62): `action.guard = digest(&("workflow-session/v1", &action.guard, &context.binding));`
- head line 64 (base 64): `Ok(view)`
- head line 65 (base 65): `}`
- head line 66 (base 66): `fn selection(snapshot: &WorkflowSnapshot, workspace: Uuid, item: &str, selected: Action,`
- head line 67 (base 67): `revision: u64, epoch: u64, reason: Option<&str>) -> Result<(Intent, cards::RunCard), SessionError>`
- head line 69 (base 69): `if snapshot.state.workspace != workspace.to_string() || revision != snapshot.state.revision`
- head line 70 (base 70): `|| epoch != snapshot.state.epoch { return Err(stale()); }`
- head line 71 (base 71): `let view = project(&snapshot.state, &snapshot.context, snapshot.style)?;`
- head line 72 (base 72): `let card = view.runs.iter().find(|c| c.item == item).ok_or_else(stale)?;`
- head line 73 (base 73): `if !card.actions.contains(&selected) { return Err(stale()); }`
- head line 74 (base 74): `let pure = cards::project(&snapshot.state, &snapshot.context.capabilities, snapshot.style).map_err(|`
- head line 75 (base 75): `let original = pure.runs.iter().find(|c| c.item == item).and_then(|c|`
- head line 76 (base 76): `c.actions.iter().find(|a| a.kind == selected.kind && a.label == selected.label)).ok_or_else(stale)?;`
- head line 77 (base 77): `let intent = cards::action_with_reason(&snapshot.state, &snapshot.context.capabilities, snapshot.sty`
- head line 78 (base 78): `Ok((intent, card.clone()))`
- head line 79 (base 79): `}`
- head line 80 (base 80): `fn mutation(workspace: Uuid, command: Command, card: cards::RunCard,`
- head line 81 (base 81): `identity: WorkflowCommandIdentity) -> Result<PreparedWorkflowResult, SessionError>`
- head line 83 (base 83): `if identity.id.is_empty() || identity.id.len() > 100 { return Err(invalid("invalid workflow command `
- head line 84 (base 84): `let mutation = Mutation { id: identity.id, sequence: identity.sequence, revision: identity.revision,`
- head line 86 (base 86): `let action = match command {`
- head line 87 (base 87): `Command::Approve { item, run, pin, candidate } => wire::Action::Approve { mutation, item, run, pin, `
- head line 88 (base 88): `Command::Review { item, run, evidence, passed, reason } => wire::Action::Review {`
- head line 89 (base 89): `mutation, item, run, pin: card.definition_pin.clone(), evidence, passed, reason },`

Lost in `crates/client/src/ssh.rs`:

- head line 79 (base 79): `pub fn word(&self) -> &'static str {`
- head line 80 (base 80): `match self {`
- head line 81 (base 81): `SshError::Connect { .. } => "unreachable",`
- head line 82 (base 82): `SshError::Handshake(_) => "handshake_failed",`
- head line 83 (base 83): `SshError::AuthRejected { .. } => "key_rejected",`
- head line 84 (base 84): `SshError::BadKey(_) => "bad_key",`
- head line 85 (base 85): `SshError::HostKeyChanged { .. } => "host_key_changed",`
- head line 86 (base 86): `SshError::HostKeyUnknown { .. } => "host_key_unknown",`
- head line 87 (base 87): `SshError::Exec(_) => "exec_failed",`
- head line 88 (base 88): `SshError::RelayOnly => "relay_only",`
- head line 90 (base 90): `}`
- head line 125 (base 125): `async fn check_server_key(`
- head line 126 (base 126): `&mut self,`
- head line 127 (base 127): `key: &ssh_key::PublicKey,`
- head line 128 (base 128): `) -> Result<bool, Self::Error> {`
- head line 131 (base 131): `let fingerprint = key.fingerprint(ssh_key::HashAlg::Sha256).to_string();`
- head line 132 (base 132): `*self.verdict.fingerprint.lock().unwrap() = Some(fingerprint.clone());`
- head line 134 (base 134): `match &self.policy {`
- head line 147 (base 147): `HostKeyPolicy::Accept => Ok(true),`
- head line 149 (base 149): `}`
- head line 185 (base 185): `pub async fn open(destination: &Destination) -> Result<Self, SshError> {`
- head line 186 (base 186): `let key = decode_key(&destination.private_key, destination.passphrase.as_deref())?;`
- head line 188 (base 188): `let verdict = Arc::new(KeyVerdict::default());`
- head line 190 (base 190): `Verifier { policy: destination.host_key.clone(), verdict: Arc::clone(&verdict) };`
- head line 192 (base 192): `let config = config_for(&destination.reach);`
- head line 194 (base 194): `let handle = match &destination.reach {`
- head line 196 (base 196): `match client::connect(config, (host.as_str(), *port), verifier).await {`
- head line 199 (base 199): `return Err(SshError::Connect {`
- head line 200 (base 200): `host: host.clone(),`
- head line 201 (base 201): `port: *port,`
- head line 202 (base 202): `source,`
- head line 203 (base 203): `});`
- head line 208 (base 208): `Reach::Relay => return Err(SshError::RelayOnly),`
- head line 212 (base 212): `}`
- head line 218 (base 218): `async fn open_over<S>(destination: &Destination, stream: S) -> Result<Self, SshError>`
- head line 219 (base 219): `where`
- head line 220 (base 220): `S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,`
- head line 221 (base 221): `{`
- head line 222 (base 222): `let key = decode_key(&destination.private_key, destination.passphrase.as_deref())?;`
- head line 223 (base 223): `let verdict = Arc::new(KeyVerdict::default());`

Lost in `crates/client/src/task_board_view.rs`:

- head line 49 (base 49): `fn view(self) -> StatusView {`
- head line 50 (base 50): `StatusView {`
- head line 51 (base 51): `wire: self.wire,`
- head line 52 (base 52): `title: self.title,`
- head line 53 (base 53): `finished: self.finished,`
- head line 54 (base 54): `holds_blocks: self.holds_blocks,`
- head line 55 (base 55): `action: (self.wire == "needs_decision").then_some("Answer to unblock this"),`
- head line 56 (base 56): `}`
- head line 57 (base 57): `}`
- head line 60 (base 60): `fn age(seconds: f64) -> String {`
- head line 61 (base 61): `match seconds.max(0.0) {`
- head line 62 (base 62): `s if s < 60.0 => "just now".into(),`
- head line 63 (base 63): `s if s < 3600.0 => format!("{}m ago", (s / 60.0) as u64),`
- head line 64 (base 64): `s if s < DAY => format!("{}h ago", (s / 3600.0) as u64),`
- head line 65 (base 65): `s if s < 30.0 * DAY => format!("{}d ago", (s / DAY) as u64),`
- head line 66 (base 66): `s if s < 365.0 * DAY => format!("{}mo ago", ((s / (30.0 * DAY)) as u64).min(11)),`
- head line 67 (base 67): `s => format!("{}y ago", (s / (365.0 * DAY)) as u64),`
- head line 69 (base 69): `}`
- head line 71 (base 71): `fn waiting(count: i64) -> Option<String> {`
- head line 72 (base 72): `match count {`
- head line 73 (base 73): `..=0 => None,`
- head line 74 (base 74): `1 => Some("1 task is waiting on you".into()),`
- head line 75 (base 75): `n => Some(format!("{n} tasks are waiting on you")),`
- head line 77 (base 77): `}`
- head line 87 (base 87): `fn clock(status: Status, now: f64, since: f64, created: Option<f64>, updated: Option<f64>) -> ClockV`
- head line 88 (base 88): `let last_moved = since.max(updated.unwrap_or(since));`
- head line 89 (base 89): `let stopped_for = (now - last_moved).max(0.0);`
- head line 90 (base 90): `let stale_note = (status.active && stopped_for >= DAY).then(|| match (stopped_for / DAY) as u64 {`
- head line 91 (base 91): `1 => "Hasn’t moved in a day".into(),`
- head line 93 (base 93): `});`
- head line 94 (base 94): `let time_note = if status.finished {`
- head line 95 (base 95): `Some(format!("{} {}", status.title, age(now - since)))`
- head line 96 (base 96): `} else if stale_note.is_none() {`
- head line 97 (base 97): `created.map(|created| match updated.filter(|updated| *updated > created) {`
- head line 98 (base 98): `Some(updated) => format!("Updated {}", age(now - updated)),`
- head line 100 (base 100): `})`
- head line 102 (base 102): `None`
- head line 104 (base 104): `ClockView { last_moved, stopped_for, stale_note, time_note }`
- head line 105 (base 105): `}`
- head line 120 (base 120): `pub fn status_title(wire: &str) -> Option<&'static str> {`

Lost in `crates/client/src/task_starts_json.rs`:

- head line 15 (base 15): `pub fn wait_kind_word(raw: i32) -> &'static str {`
- head line 16 (base 16): `match pb::TaskWaitKind::try_from(raw) {`
- head line 17 (base 17): `Ok(pb::TaskWaitKind::InLine) => "in_line",`
- head line 18 (base 18): `Ok(pb::TaskWaitKind::Until) => "until",`
- head line 19 (base 19): `Ok(pb::TaskWaitKind::After) => "after",`
- head line 20 (base 20): `Ok(pb::TaskWaitKind::Parked) => "parked",`
- head line 21 (base 21): `Ok(pb::TaskWaitKind::Unspecified) | Err(_) => "unknown",`
- head line 23 (base 23): `}`
- head line 25 (base 25): `pub fn line_word(raw: i32) -> &'static str {`
- head line 26 (base 26): `match pb::TaskLine::try_from(raw) {`
- head line 28 (base 28): `Ok(pb::TaskLine::Build) => "build",`
- head line 29 (base 29): `Ok(pb::TaskLine::Unspecified) | Err(_) => "unknown",`
- head line 31 (base 31): `}`
- head line 33 (base 33): `pub fn event_word(raw: i32) -> &'static str {`
- head line 34 (base 34): `match pb::TaskWaitEvent::try_from(raw) {`
- head line 35 (base 35): `Ok(pb::TaskWaitEvent::Release) => "release",`
- head line 38 (base 38): `Ok(pb::TaskWaitEvent::Unspecified) | Err(_) => "unknown",`
- head line 40 (base 40): `}`
- head line 42 (base 42): `pub fn worker_state_word(raw: i32) -> &'static str {`
- head line 43 (base 43): `match pb::TaskWorkerState::try_from(raw) {`
- head line 45 (base 45): `Ok(pb::TaskWorkerState::Finished) => "finished",`
- head line 47 (base 47): `Ok(pb::TaskWorkerState::Unobserved) => "unobserved",`
- head line 48 (base 48): `Ok(pb::TaskWorkerState::Unspecified) | Err(_) => "unknown",`
- head line 50 (base 50): `}`
- head line 54 (base 54): `pub fn wait_json(wait: &pb::TaskWait) -> serde_json::Value {`
- head line 55 (base 55): `let mut out = json!({ "kind": wait_kind_word(wait.kind), "since": crate::tasks_json::said(wait.since`
- head line 56 (base 56): `match pb::TaskWaitKind::try_from(wait.kind) {`
- head line 58 (base 58): `out["line"] = json!(line_word(wait.line));`
- head line 59 (base 59): `out["position"] = json!(wait.position);`
- head line 60 (base 60): `out["ahead"] = json!(wait.ahead);`
- head line 62 (base 62): `Ok(pb::TaskWaitKind::Until) => out["until"] = json!(wait.until),`
- head line 63 (base 63): `Ok(pb::TaskWaitKind::After) => out["event"] = json!(event_word(wait.event)),`
- head line 64 (base 64): `_ => {}`
- head line 66 (base 66): `out`
- head line 67 (base 67): `}`
- head line 70 (base 70): `pub fn worker_json(worker: &pb::TaskWorker) -> serde_json::Value {`
- head line 71 (base 71): `json!({`
- head line 72 (base 72): `"id": uuid_of(&worker.id).to_string(),`
- head line 73 (base 73): `"harness": worker.harness,`
- head line 74 (base 74): `"agent_id": worker.agent_id,`

Lost in `crates/client/src/tasks_json.rs`:

- head line 28 (base 28): `pub fn status_word(raw: i32) -> &'static str {`
- head line 29 (base 29): `match pb::TaskStatus::try_from(raw) {`
- head line 30 (base 30): `Ok(pb::TaskStatus::Backlog) => "backlog",`
- head line 31 (base 31): `Ok(pb::TaskStatus::Todo) => "todo",`
- head line 32 (base 32): `Ok(pb::TaskStatus::NeedsDecision) => "needs_decision",`
- head line 33 (base 33): `Ok(pb::TaskStatus::InProgress) => "in_progress",`
- head line 34 (base 34): `Ok(pb::TaskStatus::InReview) => "in_review",`
- head line 37 (base 37): `Ok(pb::TaskStatus::Unspecified) | Err(_) => "unknown",`
- head line 39 (base 39): `}`
- head line 42 (base 42): `pub fn note_kind_word(raw: i32) -> &'static str {`
- head line 43 (base 43): `match pb::TaskNoteKind::try_from(raw) {`
- head line 45 (base 45): `Ok(pb::TaskNoteKind::Finding) => "finding",`
- head line 46 (base 46): `Ok(pb::TaskNoteKind::Question) => "question",`
- head line 47 (base 47): `Ok(pb::TaskNoteKind::Answer) => "answer",`
- head line 51 (base 51): `Ok(pb::TaskNoteKind::Created) => "created",`
- head line 54 (base 54): `Ok(pb::TaskNoteKind::Unspecified) | Err(_) => "unknown",`
- head line 56 (base 56): `}`
- head line 61 (base 61): `pub fn stale_for_seconds(since: i64, now: i64) -> i64 {`
- head line 62 (base 62): `now.saturating_sub(since).max(0) / 1000`
- head line 63 (base 63): `}`
- head line 72 (base 72): `pub fn last_moved(task: &pb::Task) -> i64 {`
- head line 73 (base 73): `if task.updated_at > 0 { task.updated_at.max(task.status_since) } else { task.status_since }`
- head line 74 (base 74): `}`
- head line 83 (base 83): `pub fn said(millis: i64) -> serde_json::Value {`
- head line 84 (base 84): `if millis > 0 { json!(millis) } else { serde_json::Value::Null }`
- head line 85 (base 85): `}`
- head line 89 (base 89): `pub fn list_json(tasks: &[pb::Task], now: i64) -> serde_json::Value {`
- head line 90 (base 90): `json!({ "tasks": tasks.iter().map(|t| task_json(t, now)).collect::<Vec<_>>() })`
- head line 91 (base 91): `}`
- head line 96 (base 96): `pub fn board_json(list: &pb::TaskList, now: i64) -> serde_json::Value {`
- head line 97 (base 97): `let mut board = list_json(&list.items, now);`
- head line 98 (base 98): `if let Some(reads) = &list.reads {`
- head line 99 (base 99): `board["reads"] = crate::session::reads_json(reads);`
- head line 100 (base 100): `}`
- head line 101 (base 101): `board`
- head line 102 (base 102): `}`
- head line 106 (base 106): `pub fn detail_json(detail: &pb::TaskDetail, now: i64) -> serde_json::Value {`
- head line 107 (base 107): `json!({`
- head line 108 (base 108): `"task": detail.task.as_ref().map(|t| task_json(t, now)),`
- head line 109 (base 109): `"notes": detail.notes.iter().map(note_json).collect::<Vec<_>>(),`

Lost in `crates/client/src/terminal_input.rs`:

- head line 20 (base 20): `pub fn composer(input: WriterInput, sending: bool, connected: bool, has_draft: bool) -> ComposerInpu`
- head line 21 (base 21): `let problem = match input {`
- head line 22 (base 22): `_ if sending => Some(SEND_IN_FLIGHT),`
- head line 24 (base 24): `WriterInput::Viewing => Some(READ_ONLY),`
- head line 28 (base 28): `ComposerInput { can_send: problem.is_none() && has_draft, problem }`
- head line 29 (base 29): `}`
- head line 39 (base 39): `pub fn writer_changed(previous: WriterInput, next: WriterInput, has_buffered_keys: bool) -> Buffered`
- head line 40 (base 40): `match (previous, next) {`
- head line 41 (base 41): `_ if previous == next => BufferedKeys::Keep,`
- head line 42 (base 42): `(_, WriterInput::Writable) => BufferedKeys::Flush,`
- head line 44 (base 44): `(WriterInput::Claiming, WriterInput::Viewing) if has_buffered_keys => BufferedKeys::Refused,`
- head line 45 (base 45): `_ => BufferedKeys::Clear,`
- head line 47 (base 47): `}`
- head line 57 (base 57): `pub fn raw_key(input: WriterInput, attaching: bool, buffered_bytes: usize, key_bytes: usize) -> RawK`
- head line 58 (base 58): `match input {`
- head line 59 (base 59): `WriterInput::Viewing => RawKey::Ignore,`
- head line 60 (base 60): `WriterInput::Writable if !attaching => RawKey::Write,`
- head line 61 (base 61): `_ if buffered_bytes.saturating_add(key_bytes) > 64 * 1024 => RawKey::BufferFull,`
- head line 62 (base 62): `_ => RawKey::Buffer,`
- head line 64 (base 64): `}`
- head line 72 (base 72): `fn an_outstanding_send_takes_precedence_over_a_lease_change() {`
- head line 73 (base 73): `let view = composer(Viewing, true, true, true);`
- head line 74 (base 74): `assert!(!view.can_send);`
- head line 75 (base 75): `assert_eq!(view.problem, Some(SEND_IN_FLIGHT));`
- head line 76 (base 76): `assert_eq!(composer(Viewing, false, true, true).problem, Some(READ_ONLY));`
- head line 77 (base 77): `}`
- head line 80 (base 80): `fn a_repeated_claim_preserves_buffered_keys_until_it_resolves() {`
- head line 81 (base 81): `assert!(matches!(writer_changed(Claiming, Claiming, true), BufferedKeys::Keep));`
- head line 82 (base 82): `assert!(matches!(writer_changed(Claiming, Writable, true), BufferedKeys::Flush));`
- head line 83 (base 83): `assert!(matches!(writer_changed(Claiming, Viewing, true), BufferedKeys::Refused));`
- head line 84 (base 84): `assert!(matches!(writer_changed(Claiming, Viewing, false), BufferedKeys::Clear));`
- head line 85 (base 85): `}`
- head line 88 (base 88): `fn the_key_buffer_limit_applies_during_attach_and_claim() {`
- head line 89 (base 89): `for (input, attaching) in [(Claiming, false), (Writable, true)] {`
- head line 90 (base 90): `assert!(matches!(raw_key(input, attaching, 65_535, 1), RawKey::Buffer));`
- head line 91 (base 91): `assert!(matches!(raw_key(input, attaching, 65_535, 2), RawKey::BufferFull));`
- head line 93 (base 93): `assert!(matches!(raw_key(Writable, false, 0, 1), RawKey::Write));`
- head line 94 (base 94): `assert!(matches!(raw_key(Viewing, false, 0, 1), RawKey::Ignore));`
- head line 95 (base 95): `}`

Lost in `crates/client/src/ticket_keys.rs`:

- head line 25 (base 25): `fn joins(c: char) -> bool {`
- head line 26 (base 26): `c.is_alphanumeric() || c == '_' || c == '-'`
- head line 27 (base 27): `}`
- head line 35 (base 35): `pub fn matches(text: &str, known: impl Fn(&str) -> bool) -> Vec<Match<'_>> {`
- head line 36 (base 36): `let bytes = text.as_bytes();`
- head line 37 (base 37): `let run = |from: usize, test: fn(&u8) -> bool| from + bytes[from..].iter().take_while(|b| test(b)).c`
- head line 38 (base 38): `let mut found = Vec::new();`
- head line 40 (base 40): `let (mut walked, mut units) = (0, 0);`
- head line 41 (base 41): `let mut at = 0;`
- head line 42 (base 42): `while at < bytes.len() {`
- head line 43 (base 43): `if !bytes[at].is_ascii_alphanumeric() || text[..at].chars().next_back().is_some_and(joins) {`
- head line 44 (base 44): `at += 1;`
- head line 45 (base 45): `continue;`
- head line 46 (base 46): `}`
- head line 47 (base 47): `let hyphen = run(at, u8::is_ascii_alphanumeric);`
- head line 48 (base 48): `if bytes.get(hyphen) != Some(&b'-') || !bytes.get(hyphen + 1).is_some_and(u8::is_ascii_digit) {`
- head line 49 (base 49): `at = hyphen;`
- head line 50 (base 50): `continue;`
- head line 51 (base 51): `}`
- head line 52 (base 52): `let end = run(hyphen + 1, u8::is_ascii_digit);`
- head line 53 (base 53): `let version = bytes.get(end) == Some(&b'.') && bytes.get(end + 1).is_some_and(u8::is_ascii_digit);`
- head line 54 (base 54): `if !version && !text[end..].chars().next().is_some_and(joins) && !in_url(text, at, end) {`
- head line 55 (base 55): `let key = &text[at..end];`
- head line 56 (base 56): `if known(key) {`
- head line 57 (base 57): `units += text[walked..at].encode_utf16().count();`
- head line 58 (base 58): `walked = at;`
- head line 59 (base 59): `found.push(Match { start: units, key });`
- head line 60 (base 60): `}`
- head line 61 (base 61): `}`
- head line 62 (base 62): `at = end;`
- head line 64 (base 64): `found`
- head line 65 (base 65): `}`
- head line 68 (base 68): `fn in_url(text: &str, from: usize, to: usize) -> bool {`
- head line 69 (base 69): `let space = |c: char| matches!(c, '\t'..='\r' | ' ');`
- head line 70 (base 70): `let start = text[..from].rfind(space).map_or(0, |i| i + 1);`
- head line 71 (base 71): `let end = text[to..].find(space).map_or(text.len(), |i| to + i);`
- head line 72 (base 72): `text[start..end].contains("://")`
- head line 73 (base 73): `}`
- head line 95 (base 95): `pub fn from_boards(boards: impl IntoIterator<Item = (String, Value)>) -> Self {`
- head line 96 (base 96): `let mut cards: HashMap<String, Vec<Card>> = HashMap::new();`

Lost in `crates/client/src/usage_json.rs`:

- head line 18 (base 18): `pub fn spend(t: &pb::UsageTotals) -> Spend {`
- head line 19 (base 19): `Spend {`
- head line 20 (base 20): `turns: t.turns,`
- head line 21 (base 21): `turns_partial: t.turns_partial,`
- head line 22 (base 22): `turns_not_reported: t.turns_not_reported,`
- head line 23 (base 23): `subagent_runs: t.subagent_runs,`
- head line 24 (base 24): `active_ms: t.active_ms,`
- head line 25 (base 25): `input_tokens: t.input_tokens,`
- head line 26 (base 26): `output_tokens: t.output_tokens,`
- head line 27 (base 27): `cache_read_tokens: t.cache_read_tokens,`
- head line 28 (base 28): `cache_write_tokens: t.cache_write_tokens,`
- head line 29 (base 29): `cost_reported_micros: t.cost_reported_micros,`
- head line 30 (base 30): `cost_estimated_micros: t.cost_estimated_micros,`
- head line 31 (base 31): `unpriced_tokens: t.unpriced_tokens,`
- head line 32 (base 32): `price_tables: t.price_tables.clone(),`
- head line 33 (base 33): `}`
- head line 34 (base 34): `}`
- head line 36 (base 36): `pub fn task_spend(u: &pb::TaskUsage) -> TaskSpend {`
- head line 38 (base 38): `task: Uuid::from_slice(&u.task_id).map(|id| id.to_string()).unwrap_or_default(),`
- head line 39 (base 39): `price_table: u.price_table.clone(),`
- head line 40 (base 40): `totals: u.totals.as_ref().map(spend).unwrap_or_default(),`
- head line 41 (base 41): `by_harness_model: u`
- head line 42 (base 42): `.by_harness_model`
- head line 43 (base 43): `.iter()`
- head line 45 (base 45): `harness: g.harness.clone().unwrap_or_default(),`
- head line 46 (base 46): `model: g.model.clone().unwrap_or_default(),`
- head line 47 (base 47): `totals: g.totals.as_ref().map(spend).unwrap_or_default(),`
- head line 48 (base 48): `})`
- head line 51 (base 51): `}`
- head line 92 (base 92): `pub fn said(spend: &TaskSpend) -> UsageSaid {`
- head line 93 (base 93): `let t = &spend.totals;`
- head line 95 (base 95): `nothing: t.is_empty().then(|| NOTHING_YET.to_string()),`
- head line 96 (base 96): `tokens: t.tokens_line(),`
- head line 97 (base 97): `token_detail: t.token_detail(),`
- head line 98 (base 98): `cost: t.cost_line(),`
- head line 99 (base 99): `priced: t.is_priced(),`
- head line 100 (base 100): `time: t.time_line(),`
- head line 101 (base 101): `rows: spend`
- head line 102 (base 102): `.rows()`
- head line 103 (base 103): `.into_iter()`

Lost in `crates/client/src/web_board.rs`:

- head line 15 (base 15): `pub fn can_write(scope: &str) -> bool {`
- head line 16 (base 16): `matches!(scope, "control" | "host_admin")`
- head line 17 (base 17): `}`
- head line 19 (base 19): `fn movement(task: &Value) -> i64 {`
- head line 20 (base 20): `["created_at", "updated_at", "status_since"].iter()`
- head line 21 (base 21): `.filter_map(|name| task[name].as_i64()).max().unwrap_or_default()`
- head line 22 (base 22): `}`
- head line 24 (base 24): `pub fn board(raw: &Value, scope: &str) -> Value {`
- head line 25 (base 25): `let tasks = raw["tasks"].as_array().map(Vec::as_slice).unwrap_or_default();`
- head line 26 (base 26): `let reads = &raw["reads"];`
- head line 27 (base 27): `let floor = reads["floor_ms"].as_i64();`
- head line 28 (base 28): `let marks: HashMap<_, _> = reads["opened"].as_array().into_iter().flatten()`
- head line 29 (base 29): `.filter_map(|mark| Some((mark["task_id"].as_str()?, mark["opened_ms"].as_i64()?))).collect();`
- head line 30 (base 30): `let mut columns: Vec<Vec<Value>> = vec![Vec::new(); STATUSES.len()];`
- head line 31 (base 31): `let mut through = 0;`
- head line 32 (base 32): `let mut unread = 0;`
- head line 33 (base 33): `for task in tasks {`
- head line 34 (base 34): `let Some(i) = STATUSES.iter().position(|status| task["status"] == status.wire) else { continue };`
- head line 35 (base 35): `let at = movement(task);`
- head line 36 (base 36): `through = through.max(at);`
- head line 37 (base 37): `let fresh = floor.is_some_and(|floor| {`
- head line 38 (base 38): `at > floor.max(task["id"].as_str().and_then(|id| marks.get(id).copied()).unwrap_or_default())`
- head line 39 (base 39): `});`
- head line 40 (base 40): `unread += usize::from(fresh);`
- head line 41 (base 41): `columns[i].push(json!({`
- head line 42 (base 42): `"id": task["id"], "key": task["key"], "title": task["title"],`
- head line 43 (base 43): `"unread": fresh.then_some("Unread"),`
- head line 44 (base 44): `}));`
- head line 46 (base 46): `let write = can_write(scope);`
- head line 47 (base 47): `json!({`
- head line 48 (base 48): `"title": "Board", "refresh": "Refresh", "empty": "No tickets",`
- head line 49 (base 49): `"unread": floor.map(|_| format!("{unread} unread")),`
- head line 50 (base 50): `"markAll": (write && unread > 0).then(|| json!({"label":"Mark Board Read", "through":through})),`
- head line 51 (base 51): `"columns": STATUSES.iter().zip(columns).map(|(status, rows)| json!({`
- head line 52 (base 52): `"title": status.title, "rows": rows,`
- head line 55 (base 55): `}`
- head line 57 (base 57): `pub fn destinations(task: &pb::Task, terminals: &[pb::Terminal], trees: &[pb::Worktree]) -> (Option<`
- head line 58 (base 58): `let agent = terminals.iter().filter(|t| t.task_id.as_ref() == Some(&task.id))`
- head line 59 (base 59): `.filter(|t| matches!(TerminalRole::try_from(t.role), Ok(TerminalRole::Agent)))`
- head line 60 (base 60): `.filter(|t| matches!(TerminalState::try_from(t.state), Ok(TerminalState::Running | TerminalState::St`

Lost in `crates/client/src/web_review.rs`:

- head line 20 (base 20): `pub fn scope(self) -> &'static str {`
- head line 21 (base 21): `match self {`
- head line 22 (base 22): `Self::Branch => "branch",`
- head line 23 (base 23): `Self::Local => "local",`
- head line 25 (base 25): `}`
- head line 90 (base 90): `pub fn new(tree: Uuid, changes: &'a pb::ChangeSet, mut position: Position) -> Self {`
- head line 91 (base 91): `let scope = position.comparison.scope();`
- head line 92 (base 92): `let local = matches!(position.comparison, Comparison::Local);`
- head line 93 (base 93): `let id = digest(&(`
- head line 94 (base 94): `"web-review/v1",`
- head line 95 (base 95): `tree,`
- head line 96 (base 96): `scope,`
- head line 97 (base 97): `&changes.base_commit,`
- head line 98 (base 98): `&changes.head_commit,`
- head line 99 (base 99): `local.then_some(&changes.worktree_digest),`
- head line 100 (base 100): `));`
- head line 101 (base 101): `let stale = !position.candidate.is_empty() && position.candidate != id;`
- head line 102 (base 102): `let mut files = BTreeMap::new();`
- head line 103 (base 103): `if local {`
- head line 104 (base 104): `if let Some(working) = &changes.working_tree {`
- head line 113 (base 113): `}`
- head line 115 (base 115): `files.extend(changes.files.iter().map(|file| (file.path.as_str(), file)));`
- head line 117 (base 117): `if !files.contains_key(position.file.as_str()) {`
- head line 118 (base 118): `position.file = files.keys().next().copied().unwrap_or_default().to_owned();`
- head line 119 (base 119): `position.from = 0;`
- head line 120 (base 120): `position.line.clear();`
- head line 121 (base 121): `}`
- head line 122 (base 122): `if stale || position.candidate.is_empty() {`
- head line 123 (base 123): `position.from = 0;`
- head line 124 (base 124): `position.line.clear();`
- head line 125 (base 125): `}`
- head line 126 (base 126): `position.candidate.clone_from(&id);`
- head line 127 (base 127): `Self {`
- head line 128 (base 128): `id,`
- head line 129 (base 129): `position,`
- head line 130 (base 130): `stale,`
- head line 131 (base 131): `files,`
- head line 132 (base 132): `change_set: changes,`
- head line 133 (base 133): `}`
- head line 134 (base 134): `}`

Lost in `crates/client/src/work_view.rs`:

- head line 125 (base 125): `fn id(bytes: &[u8]) -> Option<String> {`
- head line 126 (base 126): `Uuid::from_slice(bytes).ok().map(|u| u.to_string())`
- head line 127 (base 127): `}`
- head line 129 (base 129): `pub fn terminal(t: wire::Terminal) -> Option<Terminal> {`
- head line 130 (base 130): `let orchestrator = t.role == TerminalRole::Orchestrator as i32;`
- head line 131 (base 131): `let agent = matches!(TerminalRole::try_from(t.role), Ok(TerminalRole::Agent | TerminalRole::Orchestr`
- head line 132 (base 132): `|| !matches!(AgentActivity::try_from(t.activity), Ok(AgentActivity::None | AgentActivity::Unspecifie`
- head line 134 (base 134): `id: id(&t.id)?,`
- head line 135 (base 135): `worktree: id(&t.worktree_id).unwrap_or_default(),`
- head line 136 (base 136): `title: if t.title.is_empty() { "Terminal".into() } else { t.title },`
- head line 137 (base 137): `workspace: t.workspace_id.as_deref().and_then(id),`
- head line 138 (base 138): `state: TerminalState::try_from(t.state).map(|s| s.as_str_name().trim_start_matches("TERMINAL_STATE_"`
- head line 139 (base 139): `columns: t.columns,`
- head line 140 (base 140): `rows: t.rows,`
- head line 141 (base 141): `agent,`
- head line 142 (base 142): `orchestrator,`
- head line 143 (base 143): `restart_refusal: t.restart_refusal,`
- head line 145 (base 145): `}`
- head line 180 (base 180): `pub fn label(self) -> &'static str {`
- head line 181 (base 181): `match self { Self::Shell => "Shell", Self::Codex => "Codex", Self::Claude => "Claude Code", Self::Cu`
- head line 182 (base 182): `}`
- head line 184 (base 184): `pub fn command(self) -> &'static str {`
- head line 185 (base 185): `match self { Self::Shell => "shell", Self::Codex => "codex", Self::Claude => "claude", Self::Cursor `
- head line 186 (base 186): `}`
- head line 190 (base 190): `pub fn models(self) -> &'static [&'static str] {`
- head line 191 (base 191): `match self {`
- head line 192 (base 192): `Self::Shell => &[],`
- head line 193 (base 193): `Self::Claude => &["opus", "sonnet", "haiku"],`
- head line 194 (base 194): `Self::Codex => &["gpt-5.6-sol", "gpt-5.6-sol-high"],`
- head line 195 (base 195): `Self::Cursor => &["auto", "sonnet-4.5", "gpt-5"],`
- head line 197 (base 197): `}`
- head line 200 (base 200): `fn program(self) -> Option<&'static str> {`
- head line 201 (base 201): `match self { Self::Shell => None, Self::Cursor => Some("cursor-agent"), _ => Some(self.command()) }`
- head line 202 (base 202): `}`
- head line 206 (base 206): `pub fn launch(self, model: &str) -> Option<String> {`
- head line 207 (base 207): `match model {`
- head line 208 (base 208): `"" => Some(self.command().into()),`
- head line 209 (base 209): `model if self.models().contains(&model) => Some(format!("{}:{model}", self.command())),`
- head line 210 (base 210): `_ => None,`
- head line 212 (base 212): `}`

Lost in `crates/client/src/workday.rs`:

- head line 68 (base 68): `pub fn health(runner: &str, connection: Connection) -> Health {`
- head line 69 (base 69): `let retry = Some("Reconnect");`
- head line 70 (base 70): `let reconnecting = || Some(format!("Reconnecting to {runner}…"));`
- head line 71 (base 71): `let (state, title, detail, action) = match connection {`
- head line 73 (base 73): `let state = match path {`
- head line 74 (base 74): `Some(Path::Direct) => "Connected directly",`
- head line 75 (base 75): `Some(Path::Relay) => "Connected through a relay",`
- head line 76 (base 76): `None => "Connected",`
- head line 78 (base 78): `(state, None, None, None)`
- head line 80 (base 80): `Connection::Resuming => (`
- head line 81 (base 81): `"Reconnecting",`
- head line 82 (base 82): `reconnecting(),`
- head line 83 (base 83): `Some("The network changed, so Far Cooler is moving the connection to the new one. The terminal stays`
- head line 84 (base 84): `None,`
- head line 85 (base 85): `),`
- head line 86 (base 86): `Connection::Retrying => (`
- head line 87 (base 87): `"Reconnecting",`
- head line 88 (base 88): `reconnecting(),`
- head line 89 (base 89): `Some(format!(`
- head line 90 (base 90): `"The connection to {runner} dropped, so Far Cooler is reconnecting by itself. The terminal comes bac`
- head line 91 (base 91): `)),`
- head line 92 (base 92): `None,`
- head line 93 (base 93): `),`
- head line 95 (base 95): `let detail = match (stuck, tunnel) {`
- head line 96 (base 96): `(Some(Stuck::Passkey), _) => format!(`
- head line 97 (base 97): `"The connection to {runner} dropped and couldn’t be moved to this network, so Far Cooler needs to si`
- head line 99 (base 99): `(Some(Stuck::GaveUp { seconds }), _) => format!(`
- head line 100 (base 100): `"Far Cooler has tried to reconnect to {runner} by itself for {} without an answer. Check this device`
- head line 101 (base 101): `span(seconds)`
- head line 104 (base 104): `(None, _) => "The connection dropped. Select Reconnect, then touch your passkey. The terminal comes `
- head line 106 (base 106): `("Disconnected", reconnecting(), Some(detail), retry)`
- head line 108 (base 108): `Connection::Connecting => (`
- head line 109 (base 109): `"Connecting",`
- head line 110 (base 110): `reconnecting(),`
- head line 111 (base 111): `Some("Complete the passkey prompt to sign in.".into()),`
- head line 112 (base 112): `None,`
- head line 113 (base 113): `),`
- head line 114 (base 114): `Connection::Failed => (`
- head line 115 (base 115): `"Unavailable",`
- head line 116 (base 116): `Some(format!("Couldn’t reconnect to {runner}")),`

Lost in `crates/client/src/workflow_presentation.rs`:

- head line 16 (base 16): `pub(crate) fn phase_label(phase: &Phase, style: Style) -> String { display::phase_label(phase, style`
- head line 17 (base 17): `pub(crate) fn stage_label(kind: &StageKind) -> &'static str { display::stage_label(kind) }`
- head line 18 (base 18): `pub(crate) fn gate_card(kind: GateKind, principal: &str, style: Style) -> GateCard { display::gate_c`
- head line 99 (base 99): `pub fn validate_input(kind: &ActionKind, reason: Option<&str>) -> Result<(), InputError> {`
- head line 100 (base 100): `let text = if *kind == ActionKind::RequestRework {`
- head line 101 (base 101): `if reason.is_some_and(farcooler_workflow::valid_rework_reason) { return Ok(()); }`
- head line 102 (base 102): `"Enter a nonblank rework reason of at most 4096 UTF-8 bytes, without control characters except tabs `
- head line 104 (base 104): `if reason.is_none() { return Ok(()); }`
- head line 107 (base 107): `Err(InputError { code: "workflow_reason".into(), text: text.into() })`
- head line 108 (base 108): `}`
- head line 192 (base 192): `pub fn add_stops(view: &mut Presentation, stops: &std::collections::BTreeMap<String, Stop>, style: S`
- head line 193 (base 193): `for card in &mut view.runs {`
- head line 194 (base 194): `let Some(stop) = stops.get(&card.item).filter(|s| s.run == card.run) else { continue };`
- head line 195 (base 195): `let mut reason = display::reason_card(Reason::WorktreeChanged, style);`
- head line 196 (base 196): `reason.text = stop.text.clone();`
- head line 198 (base 198): `let kept = card.phase == Phase::Failed && card.reasons.first().is_some_and(|r| r.text != card.page.r`
- head line 199 (base 199): `if kept { card.page.more.push(reason.text.clone()); } else { card.page.reason = reason.text.clone();`
- head line 200 (base 200): `card.reasons.push(reason);`
- head line 202 (base 202): `}`
- head line 204 (base 204): `pub fn project(state: &State, auth: &Capabilities, style: Style) -> Result<Presentation, Error> {`
- head line 205 (base 205): `if state.schema != 1 || state.epoch == 0 || state.items.len() > 1024 {`
- head line 207 (base 207): `}`
- head line 208 (base 208): `if auth.workspace != state.workspace || auth.epoch != state.epoch || !auth.inspect {`
- head line 209 (base 209): `return Err(Error::Unauthorized);`
- head line 210 (base 210): `}`
- head line 211 (base 211): `let snapshot_guard = digest(&("workflow-presentation/v2", state, auth));`
- head line 212 (base 212): `let mut runs = Vec::new();`
- head line 213 (base 213): `for (id, original) in &state.items {`
- head line 215 (base 215): `let mut observed = original.clone();`
- head line 216 (base 216): `if matches!(original.phase, Phase::Running | Phase::WaitingSlot | Phase::Starting | Phase::Stalled |`
- head line 217 (base 217): `observed.phase = original.execution.as_ref().map_or(Phase::WaitingSlot, |e| e.phase.clone());`
- head line 218 (base 218): `}`
- head line 219 (base 219): `let item = &observed;`
- head line 220 (base 220): `let guard = digest(&(&snapshot_guard, id));`
- head line 222 (base 222): `let valid = if item.group_of.is_some() { item.definition.validate_group() } else { item.definition.v`
- head line 223 (base 223): `if valid.is_err() || item.pin != item.definition.pin()`
- head line 224 (base 224): `|| (item.definition.schema == 1 && item.iteration > item.definition.max_reworks)`
- head line 225 (base 225): `|| (if item.phase == Phase::Done { item.stage != item.definition.stages.len() }`
- head line 226 (base 226): `else { item.stage >= item.definition.stages.len() })`
- head line 227 (base 227): `{ return Err(Error::Invalid); }`

Lost in `crates/client/src/workflow_presentation/display.rs`:

- head line 4 (base 4): `pub(super) fn phase_label(phase: &Phase, style: Style) -> String {`
- head line 5 (base 5): `style.label(match phase {`
- head line 6 (base 6): `Phase::WaitingSlot => "Waiting for a slot", Phase::Starting => "Starting", Phase::Stalled => "Stalle`
- head line 7 (base 7): `Phase::WaitingQuestion => "Waiting on a question",`
- head line 8 (base 8): `Phase::Blocked => "Waiting", Phase::WaitingApproval => "Awaiting approval",`
- head line 9 (base 9): `Phase::WaitingReview => "Awaiting review", Phase::Running => "Running",`
- head line 10 (base 10): `Phase::Uncertain => "Outcome uncertain", Phase::Cancelling => "Cancelling",`
- head line 11 (base 11): `Phase::Done => "Completed", Phase::Failed => "Failed", Phase::Cancelled => "Cancelled",`
- head line 12 (base 12): `Phase::WaitingJoin => "Waiting to land", Phase::Joined => "Queued in a batch",`
- head line 14 (base 14): `}`
- head line 15 (base 15): `pub(super) fn stage_label(kind: &StageKind) -> &'static str {`
- head line 16 (base 16): `match kind {`
- head line 17 (base 17): `StageKind::Provision => "Prepare workspace", StageKind::Build => "Build",`
- head line 18 (base 18): `StageKind::Check => "Run checks", StageKind::Review(_) => "Review",`
- head line 19 (base 19): `StageKind::Land => "Land changes", StageKind::Ci => "Check CI",`
- head line 20 (base 20): `StageKind::Tracker => "Update tracker", StageKind::Action(_) => "Run action",`
- head line 21 (base 21): `StageKind::Evaluate(_) => "Evaluate result", StageKind::Join { .. } => "Join batch",`
- head line 22 (base 22): `StageKind::AwaitBase => "Wait for base", StageKind::Fold => "Combine changes",`
- head line 23 (base 23): `StageKind::Run => "Run gate", StageKind::Push => "Push changes", StageKind::AwaitCi => "Wait for CI"`
- head line 24 (base 24): `StageKind::Route => "Choose route",`
- head line 25 (base 25): `StageKind::PushBranch => "Push branch", StageKind::OpenPr => "Open pull request",`
- head line 26 (base 26): `StageKind::PrReady => "Mark ready", StageKind::AwaitPr => "Wait for merge",`
- head line 27 (base 27): `StageKind::PushCandidate => "Start CI",`
- head line 29 (base 29): `}`
- head line 30 (base 30): `pub(super) fn stage_card(stage: &farcooler_workflow::Stage, style: Style) -> StageCard {`
- head line 31 (base 31): `let progression_label = match &stage.progression {`
- head line 32 (base 32): `Progression::Automatic => style.label("Automatic"),`
- head line 34 (base 34): `Progression::AwaitApproval { principal } => format!("Approval from {principal}"),`
- head line 36 (base 36): `StageCard { id: stage.id.clone(), kind: stage.kind.clone(), progression: stage.progression.clone(),`
- head line 37 (base 37): `label: style.label(stage_label(&stage.kind)), progression_label }`
- head line 38 (base 38): `}`
- head line 39 (base 39): `pub(super) fn gate_card(kind: GateKind, principal: &str, style: Style) -> GateCard {`
- head line 40 (base 40): `let (label, text) = match kind {`
- head line 41 (base 41): `GateKind::Approval => ("Approval required", format!("Waiting for approval from {principal}.")),`
- head line 42 (base 42): `GateKind::Review => ("Review required", format!("Waiting for a review decision from {principal}.")),`
- head line 44 (base 44): `GateCard { kind, principal: principal.into(), label: style.label(label), text }`
- head line 45 (base 45): `}`
- head line 46 (base 46): `pub(super) fn reason_card(kind: Reason, style: Style) -> ReasonCard {`
- head line 47 (base 47): `let (label, text) = match kind {`
- head line 48 (base 48): `Reason::Automatic => ("Running", "The engine is executing this stage."),`

Lost in `crates/client/src/workflow_presentation/page.rs`:

- head line 42 (base 42): `pub(super) fn short(id: &str) -> String {`
- head line 43 (base 43): `let bare = id.rsplit(':').next().unwrap_or(id);`
- head line 44 (base 44): `if bare.chars().count() > 12 && bare.chars().all(|c| c.is_ascii_hexdigit()) { bare.chars().take(8).c`
- head line 45 (base 45): `}`
- head line 46 (base 46): `fn id_row(title: &str, id: &str, style: Style) -> DetailRow {`
- head line 47 (base 47): `let value = short(id);`
- head line 48 (base 48): `DetailRow { title: style.label(title), whole: (value != id).then(|| id.to_owned()), value }`
- head line 49 (base 49): `}`
- head line 50 (base 50): `fn step_state(index: usize, current: usize, phase: &Phase) -> &'static str {`
- head line 51 (base 51): `if *phase == Phase::Done || index < current { return "Done"; }`
- head line 52 (base 52): `if index > current { return "Not started"; }`
- head line 53 (base 53): `match phase {`
- head line 54 (base 54): `Phase::WaitingSlot => "Waiting for a slot", Phase::Starting => "Starting", Phase::Stalled => "Stalle`
- head line 55 (base 55): `Phase::WaitingQuestion => "Waiting on a question",`
- head line 56 (base 56): `Phase::Running => "Running", Phase::Cancelling => "Stopping",`
- head line 57 (base 57): `Phase::WaitingApproval => "Awaiting approval", Phase::WaitingReview => "Awaiting review",`
- head line 58 (base 58): `Phase::Blocked | Phase::WaitingJoin | Phase::Joined => "Waiting",`
- head line 59 (base 59): `Phase::Uncertain => "Outcome uncertain", Phase::Failed => "Failed", Phase::Cancelled => "Cancelled",`
- head line 62 (base 62): `}`
- head line 63 (base 63): `pub(super) fn run_page(id: &str, item: &farcooler_workflow::Item, reasons: &[ReasonCard], gate: Opti`
- head line 64 (base 64): `viewer: Option<&str>, style: Style) -> RunPage`
- head line 66 (base 66): `let stage = item.definition.stages.get(item.stage).map(|s| display::stage_label(&s.kind)).unwrap_or_`
- head line 67 (base 67): `let kept = item.failure.as_deref().map(str::trim).filter(|f| !f.is_empty()).map(str::to_owned);`
- head line 68 (base 68): `let reason = item.execution.as_ref().map(|e| e.text.clone()).or(kept.clone()).or_else(|| match item.`
- head line 69 (base 69): `Phase::WaitingSlot => Some("Waiting for a slot. The runner has not reported a live claim.".into()),`
- head line 73 (base 73): `Phase::Running => Some(format!("Running: {stage}.")),`
- head line 74 (base 74): `Phase::Uncertain => Some(format!("{stage} may or may not have finished. Check it before it continues`
- head line 75 (base 75): `_ => None,`
- head line 76 (base 76): `}).or_else(|| gate.map(|g| {`
- head line 77 (base 77): `let who = if viewer == Some(g.principal.as_str()) { "your".to_owned() } else { format!("{}'s", g.pri`
- head line 78 (base 78): `match g.kind {`
- head line 79 (base 79): `GateKind::Approval => format!("Waiting for {who} approval to start {stage}."),`
- head line 80 (base 80): `GateKind::Review => format!("Waiting for {who} review of {stage}."),`
- head line 82 (base 82): `})).or_else(|| reasons.first().map(|r| r.text.clone())).unwrap_or_default();`
- head line 83 (base 83): `let mut more: Vec<String> = reasons.iter().skip(1).map(|r| r.text.clone()).collect();`
- head line 86 (base 86): `if item.iteration > 0 && item.definition.max_reworks > 0 {`
- head line 87 (base 87): `let left = item.definition.max_reworks.saturating_sub(item.iteration);`
- head line 88 (base 88): `more.push(format!("{left} rework{} left.", if left == 1 { "" } else { "s" }));`
- head line 89 (base 89): `}`
- head line 90 (base 90): `let steps = item.definition.stages.iter().enumerate().map(|(i, s)| StepRow {`

Lost in `crates/client/src/workflow_presentation/style.rs`:

- head line 18 (base 18): `pub fn label(self, sentence_case: &str) -> String {`
- head line 19 (base 19): `match self {`
- head line 20 (base 20): `Style::Apple | Style::Web => title_case(sentence_case),`
- head line 21 (base 21): `Style::Material => sentence_case.to_owned(),`
- head line 23 (base 23): `}`
- head line 32 (base 32): `pub fn title_case(text: &str) -> String {`
- head line 33 (base 33): `let words: Vec<&str> = text.split(' ').collect();`
- head line 34 (base 34): `let last = words.iter().rposition(|w| w.chars().any(char::is_alphabetic));`
- head line 35 (base 35): `words.iter().enumerate().map(|(i, word)| {`
- head line 36 (base 36): `let name = word.chars().skip(1).any(char::is_uppercase);`
- head line 37 (base 37): `let small = SMALL.contains(word);`
- head line 38 (base 38): `if name || (small && i != 0 && Some(i) != last) { return (*word).to_owned(); }`
- head line 39 (base 39): `let mut chars = word.chars();`
- head line 40 (base 40): `match chars.next() {`
- head line 41 (base 41): `Some(first) => first.to_uppercase().chain(chars).collect(),`
- head line 44 (base 44): `}).collect::<Vec<_>>().join(" ")`
- head line 45 (base 45): `}`
- head line 52 (base 52): `fn apple_and_web_set_title_case_and_material_keeps_sentence_case() {`
- head line 53 (base 53): `let cases = [`
- head line 54 (base 54): `("Awaiting approval", "Awaiting Approval"),`
- head line 55 (base 55): `("Queued in a batch", "Queued in a Batch"),`
- head line 56 (base 56): `("Waiting to land", "Waiting to Land"),`
- head line 57 (base 57): `("Wait for base", "Wait for Base"),`
- head line 58 (base 58): `("Inspect latest evidence…", "Inspect Latest Evidence…"),`
- head line 59 (base 59): `("Check CI", "Check CI"),`
- head line 60 (base 60): `("Wait for CI", "Wait for CI"),`
- head line 61 (base 61): `("Cancel run", "Cancel Run"),`
- head line 62 (base 62): `("Rework iteration", "Rework Iteration"),`
- head line 63 (base 63): `("Worktree has changes", "Worktree Has Changes"),`
- head line 64 (base 64): `("Open pull request", "Open Pull Request"),`
- head line 65 (base 65): `];`
- head line 66 (base 66): `for (source, apple) in cases {`
- head line 67 (base 67): `assert_eq!(Style::Apple.label(source), apple, "{source}");`
- head line 68 (base 68): `assert_eq!(Style::Web.label(source), apple, "{source}");`
- head line 69 (base 69): `assert_eq!(Style::Material.label(source), source, "{source}");`
- head line 71 (base 71): `}`
- head line 74 (base 74): `fn a_small_word_is_capitalized_at_either_edge_only() {`
- head line 75 (base 75): `assert_eq!(title_case("to do"), "To Do");`
- head line 76 (base 76): `assert_eq!(title_case("what to do with"), "What to Do With");`
- head line 77 (base 77): `assert_eq!(title_case("sign out…"), "Sign Out…");`

Lost in `crates/client/src/workspace_layout.rs`:

- head line 41 (base 41): `fn default() -> Self {`
- head line 42 (base 42): `Self { version: 1, main: None, side: None, focus: Slot::Main, modes: BTreeMap::new() }`
- head line 43 (base 43): `}`
- head line 95 (base 95): `fn terminal_notice(&self) -> Cow<'static, str> {`
- head line 96 (base 96): `if !self.terminals.is_empty() {`
- head line 97 (base 97): `return "Select a terminal to open in this pane.".into();`
- head line 98 (base 98): `}`
- head line 99 (base 99): `let name = match &self.workspace_name {`
- head line 100 (base 100): `Some(name) if self.workspace_count > 1 => name,`
- head line 101 (base 101): `_ => &self.runner_name,`
- head line 103 (base 103): `match &self.start_work {`
- head line 104 (base 104): `Some(action) => format!("{name} has no terminals yet. Use {action} to open one.").into(),`
- head line 107 (base 107): `}`
- head line 136 (base 136): `fn label(self) -> &'static str {`
- head line 137 (base 137): `match self {`
- head line 138 (base 138): `Self::Commands => "Commands",`
- head line 139 (base 139): `Self::Shortcuts => "Keyboard Shortcuts",`
- head line 140 (base 140): `Self::Terminals => "Terminals",`
- head line 141 (base 141): `Self::Needs => "Needs You",`
- head line 142 (base 142): `Self::Board => "Board",`
- head line 143 (base 143): `Self::Plan => "Plan",`
- head line 144 (base 144): `Self::Engine => "Engine",`
- head line 145 (base 145): `Self::Workflow => "Workflow Runs",`
- head line 146 (base 146): `Self::Orchestrator => "Orchestrator",`
- head line 147 (base 147): `Self::Split => "Split Pane",`
- head line 148 (base 148): `Self::CloseSplit => "Close Split",`
- head line 149 (base 149): `Self::FocusOther => "Focus Other Pane",`
- head line 150 (base 150): `Self::Conversation => "Chat",`
- head line 151 (base 151): `Self::RawTerminal => "Raw Terminal",`
- head line 152 (base 152): `Self::ClosePage => "Close Page",`
- head line 153 (base 153): `Self::StartWork => "New Terminal",`
- head line 154 (base 154): `Self::RenameTerminal => "Rename Terminal",`
- head line 155 (base 155): `Self::CloseTerminal => "Close Terminal",`
- head line 156 (base 156): `Self::RecoverTerminal => "Recover Terminal",`
- head line 157 (base 157): `Self::Tickets => "Tickets on Screen",`
- head line 159 (base 159): `}`
- head line 161 (base 161): `fn default_key(self) -> Option<&'static str> {`
- head line 162 (base 162): `match self {`
- head line 163 (base 163): `Self::Commands => Some("k"),`
- head line 164 (base 164): `Self::Orchestrator => Some("o"),`

Lost in `crates/client/src/workspaces_json.rs`:

- head line 34 (base 34): `pub fn workspace_json(w: &pb::Workspace) -> serde_json::Value {`
- head line 35 (base 35): `json!({`
- head line 36 (base 36): `"id": uuid_of(&w.id).to_string(),`
- head line 37 (base 37): `"short": short(&w.id),`
- head line 38 (base 38): `"repository": uuid_of(&w.repository_id).to_string(),`
- head line 39 (base 39): `"name": w.name,`
- head line 40 (base 40): `"task_prefix": w.task_prefix,`
- head line 41 (base 41): `"is_main": w.is_main,`
- head line 42 (base 42): `"ordinal": w.ordinal,`
- head line 43 (base 43): `"orchestrator": some_uuid(w.orchestrator_terminal_id.as_deref()).map(|u| u.to_string()),`
- head line 44 (base 44): `"home": w.home.as_deref().filter(|p| !p.is_empty()),`
- head line 45 (base 45): `"charter": w.charter_path.as_deref().filter(|p| !p.is_empty()),`
- head line 47 (base 47): `"wake_on_answer": w.wake_on_answer,`
- head line 51 (base 51): `"landing": w.landing.and_then(landing_word),`
- head line 52 (base 52): `"base": w.base,`
- head line 53 (base 53): `"budget_lines": w.pr_max_lines,`
- head line 54 (base 54): `"pr_cost_line": w.pr_cost_line,`
- head line 55 (base 55): `"pr_nudge": w.pr_nudge,`
- head line 56 (base 56): `"pr_nudge_hours": w.pr_nudge_hours,`
- head line 57 (base 57): `"direct_refused": w.direct_refused,`
- head line 60 (base 60): `"lead": w.lead,`
- head line 61 (base 61): `"lead_name": w.lead_name,`
- head line 65 (base 65): `"orchestrator_not_restarted": w.orchestrator_not_restarted,`
- head line 67 (base 67): `}`
- head line 71 (base 71): `pub fn landing_word(raw: i32) -> Option<&'static str> {`
- head line 72 (base 72): `match pb::LandingMode::try_from(raw) {`
- head line 73 (base 73): `Ok(pb::LandingMode::Direct) => Some("direct"),`
- head line 74 (base 74): `Ok(pb::LandingMode::PullRequests) => Some("pull_requests"),`
- head line 75 (base 75): `Ok(pb::LandingMode::Unspecified) | Err(_) => None,`
- head line 77 (base 77): `}`
- head line 86 (base 86): `pub fn role_word(raw: i32) -> Option<&'static str> {`
- head line 87 (base 87): `match pb::TerminalRole::try_from(raw) {`
- head line 88 (base 88): `Ok(pb::TerminalRole::Shell) => Some("shell"),`
- head line 89 (base 89): `Ok(pb::TerminalRole::Agent) => Some("agent"),`
- head line 90 (base 90): `Ok(pb::TerminalRole::Orchestrator) => Some("orchestrator"),`
- head line 91 (base 91): `Ok(pb::TerminalRole::Unspecified) | Err(_) => None,`
- head line 93 (base 93): `}`
- head line 97 (base 97): `pub fn workspace_of(id: Option<&[u8]>) -> Option<String> {`
- head line 98 (base 98): `some_uuid(id).map(|u| u.to_string())`
- head line 99 (base 99): `}`

## Fix replay

Each fix taken out of head (its non-test files reverted, or a removal patch written on head applied), then `cargo test` run. It must go red.

| Fix | Taken out by | Files | Result |
|---|---|---|---|
| `replay-2df33f7c0.patch` | removal patch | 1 | red |

## Verdict

**Does not hold, or not shown**: see the rows above marked no, lost or not red, and any missing part.
