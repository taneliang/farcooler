//! ov-1893's fake runner: the browser check's fake daemon (`fake_daemon.rs`, whose comments explain the parts it
//! shares) with a workspace as full as a person's. Main has an orchestrator whose replies are Markdown, agents in
//! every state, a board, a plan with landings and decisions, and three kinds of Needs you item. Every method it is
//! asked is appended to `methods` beside the typed log, and one it doesn't know is refused instead of ending it.
//! A file called `seat-exited` beside the typed log makes Main's orchestrator an exited terminal.
//! Never a real runner: nothing here touches a shell.

#[path = "../tests/support/mod.rs"]
mod support;

use std::io::{Read as _, Write as _};
use std::os::unix::net::UnixDatagram;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use bytes::{Bytes, BytesMut};
use farcooler_protocol::v1::{
    Empty, ErrorCode, NeedsYouAction, NeedsYouItem, NeedsYouKind, NeedsYouList, Repository, RepositoryList, ServerHello, TaskRef, Terminal,
    TerminalAttachResult, TerminalList, TerminalRef, TerminalRole, TerminalState, WorktreeList, request, result, wire_envelope,
};
use farcooler_protocol::{capability, framing};
use uuid::Uuid;

/// How many terminals this runner has: twelve for Main, then Billing's two.
const TERMINALS: u8 = 8;
/// Billing's id, and its decision's task.
const BILLING: Uuid = Uuid::from_u128(0x0199_0000_0000_7000_8000_0000_0000_00a2);
const REPOSITORY: Uuid = Uuid::from_u128(0x0199_0000_0000_7000_8000_0000_0000_00a3);
const SANDBOX: Uuid = Uuid::from_u128(0x0199_0000_0000_7000_8000_0000_0000_00a4);

fn id_bytes(id: Uuid) -> Bytes {
    Bytes::copy_from_slice(id.as_bytes())
}


fn title(n: u8) -> String {
    match n {
        1 => "Orchestrator",
        2 => "stu-12 builder",
        3 => "stu-14 builder",
        4 => "Shell · main",
        5 => "stu-9 builder",
        6 => "stu-8 builder",
        7 => "stu-13 builder",
        _ => "stu-7 builder",
    }
    .into()
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

fn task_id(n: u32) -> Uuid {
    Uuid::from_u128(0x0199_0000_0000_7000_8000_0000_0000_1000 + u128::from(n))
}

fn tree_id(n: u32) -> Uuid {
    Uuid::from_u128(0x0199_0000_0000_7000_8000_0000_0000_2000 + u128::from(n))
}

/// Main's board: number, title, status, minutes since it last moved.
fn board() -> Vec<(u32, &'static str, farcooler_protocol::v1::TaskStatus, i64)> {
    use farcooler_protocol::v1::TaskStatus::*;
    let mut rows = vec![
        (15, "Invoices: PDF first, or CSV first", NeedsDecision, 42),
        (12, "Invoice export writes a PDF", InProgress, 18),
        (14, "Retry a failed webhook with backoff", InProgress, 65),
        (13, "Rate-limit the public API", InReview, 130),
        (16, "Search customers by email domain", Todo, 1_500),
        (17, "Dark mode for the billing emails", Todo, 2_900),
        (18, "Drop the old export endpoint", Todo, 4_400),
        (19, "Move the nightly report to the queue", Todo, 9_000),
        (11, "Invoice numbers never repeat", Done, 12),
        (10, "Log in with a passkey", Done, 25),
        (9, "Refunds show on the invoice", Cancelled, 3_000),
    ];
    let more = ["Audit log for role changes", "Export customers as CSV", "Currency on every amount", "Weekly digest email", "Upgrade the date library", "Webhooks: sign every request"];
    for n in 0..60u32 {
        rows.push((100 + n, more[n as usize % more.len()], if n % 2 == 0 { Backlog } else { Done }, 4_000 + 700 * i64::from(n)));
    }
    rows
}

fn card(n: u32) -> farcooler_protocol::v1::Task {
    use farcooler_protocol::v1 as pb;
    let (_, title, status, ago) = board().into_iter().find(|row| row.0 == n).unwrap_or((n, "A ticket", pb::TaskStatus::Todo, 60));
    let at = now() - ago * 60_000;
    pb::Task {
        id: id_bytes(task_id(n)),
        repository_id: id_bytes(REPOSITORY),
        workspace_id: id_bytes(support::WORKSPACE),
        key: format!("stu-{n}"),
        title: title.into(),
        status: status as i32,
        status_since: at,
        created_at: at - 3_600_000,
        updated_at: at,
        intent: "Customers download an invoice as a file they can send on. The PDF matches the page, with the same numbers and the same address block.".into(),
        acceptance: vec![
            pb::TaskAcceptanceItem { id: Bytes::from_static(&[3; 16]), text: "A PDF opens in Preview".into(), met: true },
            pb::TaskAcceptanceItem { id: Bytes::from_static(&[4; 16]), text: "Totals match the invoice page to the cent".into(), met: false },
        ],
        constraints: vec!["No new runtime dependency".into()],
        labels: vec!["billing".into()],
        worktree_id: matches!(n, 12 | 13 | 14).then(|| id_bytes(tree_id(n))),
        ..Default::default()
    }
}

fn number_of(id: &[u8]) -> Option<u32> {
    board().into_iter().map(|row| row.0).find(|n| task_id(*n).as_bytes() == id)
}

fn card_detail(n: u32) -> farcooler_protocol::v1::TaskDetail {
    use farcooler_protocol::v1 as pb;
    let note = |id: u8, kind: pb::TaskNoteKind, actor: &str, ago: i64, body: &str| pb::TaskNote {
        id: Bytes::copy_from_slice(&[id; 16]), task_id: id_bytes(task_id(n)), kind: kind as i32, actor: actor.into(),
        at: now() - ago * 60_000, body: body.into(), ..Default::default()
    };
    pb::TaskDetail {
        task: Some(card(n)),
        notes: vec![
            note(5, pb::TaskNoteKind::Progress, "claude", 14, "Step 2 of 4 done: the totals come from the ledger, not the page."),
            note(6, pb::TaskNoteKind::Finding, "claude", 6, "The address block wraps at 34 characters in the old template."),
            note(7, pb::TaskNoteKind::Question, "orchestrator", 3, "PDF or CSV first?"),
        ],
        ..Default::default()
    }
}

fn worktrees() -> Vec<farcooler_protocol::v1::Worktree> {
    use farcooler_protocol::v1 as pb;
    [(12, "stu-12-invoice-pdf"), (13, "stu-13-rate-limit"), (14, "stu-14-webhook-retry")]
        .map(|(n, name)| pb::Worktree {
            id: id_bytes(tree_id(n)), repository_id: id_bytes(REPOSITORY), task_name: name.into(), branch: name.into(),
            state: pb::WorktreeState::Active as i32, workspace_id: Some(id_bytes(support::WORKSPACE)), ..Default::default()
        })
        .into()
}

fn terminals(seat_exited: bool) -> Vec<Terminal> {
    (1..=TERMINALS)
        .map(|n| {
            let state = match n {
                1 if seat_exited => TerminalState::Exited,
                5 => TerminalState::Error,
                6 => TerminalState::Lost,
                8 => TerminalState::Exited,
                _ => TerminalState::Running,
            };
            let task = match n { 2 => Some(12), 3 => Some(14), 7 => Some(13), _ => None };
            Terminal {
                id: id_bytes(terminal(n)),
                title: title(n),
                state: state as i32,
                columns: 80,
                rows: 24,
                workspace_id: Some(id_bytes(support::WORKSPACE)),
                worktree_id: task.map(|t| id_bytes(tree_id(t))).unwrap_or_default(),
                task_id: task.map(|t| id_bytes(task_id(t))),
                role: match n { 1 => TerminalRole::Orchestrator, 4 => TerminalRole::Shell, _ => TerminalRole::Agent } as i32,
                ..Default::default()
            }
        })
        .collect()
}

/// The engine's state, from the shared core's golden run: stu-12 building, and stu-13 in a landing group on CI.
fn workflow_state(workspace: Uuid) -> serde_json::Value {
    let golden: serde_json::Value =
        serde_json::from_str(include_str!("../../client/src/testdata/workflow-presentation.json")).unwrap();
    let mut state = golden[0]["request"]["snapshot"].clone();
    let item = state["items"]["item"].clone();
    state["workspace"] = workspace.to_string().into();
    state["items"] = serde_json::json!({});
    if workspace != support::WORKSPACE {
        return state;
    }
    let (mut building, mut joined, mut group) = (item.clone(), item.clone(), item.clone());
    building["stage"] = 1.into();
    joined["phase"] = "Joined".into();
    joined["grouped_in"] = "group-12-a".into();
    group["stage"] = 5.into();
    group["group_of"] = serde_json::json!({ "name": "main", "pin": item["pin"] });
    group["members"] = serde_json::json!([{ "item": "stu-13", "candidate": "c".repeat(40) }]);
    group["pushed"] = "d".repeat(40).into();
    state["items"] = serde_json::json!({ "stu-12": building, "stu-13": joined, "group-12-a": group });
    state
}

fn the_plan() -> farcooler_protocol::v1::Plan {
    use farcooler_protocol::v1 as pb;
    let at = now();
    let line = |n: u32, stage: pb::TicketStage, reason: &str, ago: i64| pb::TicketLine {
        task_id: id_bytes(task_id(n)), stage: stage as i32, reason: reason.into(), stage_since: at - ago * 60_000, ..Default::default()
    };
    let agent = |id: u128, role: pb::AgentRole, term: u8, doing: &str, n: Option<u32>| pb::Agent {
        id: id_bytes(Uuid::from_u128(id)), role: role as i32, harness: "claude".into(), terminal_id: Some(id_bytes(terminal(term))),
        doing_now: doing.into(), working: true, started_at: at - 18 * 60_000, last_at: at,
        tickets: n.map(|n| pb::AgentTicket { task_id: id_bytes(task_id(n)), role: pb::WorkRole::Build as i32, started_at: at - 18 * 60_000 }).into_iter().collect(),
        ..Default::default()
    };
    let landing = |number: u32, n: u32, phase: pb::LandingPhase, state: pb::LandingState, title: &str, ago: i64| pb::Landing {
        id: id_bytes(Uuid::from_u128(0xc00 + u128::from(number))), workspace_id: id_bytes(support::WORKSPACE), number,
        route: pb::LandingRoute::Push as i32, base: "origin/main".into(), state: state as i32, phase: phase as i32,
        state_since: at - ago * 60_000, phase_since: at - ago * 60_000, created_at: at - (ago + 20) * 60_000,
        task_ids: vec![id_bytes(task_id(n))], title: title.into(), summary: title.into(), ..Default::default()
    };
    pb::Plan {
        now_ms: at,
        themes: vec![pb::BoardThemeView {
            theme: Some(pb::BoardTheme { id: id_bytes(Uuid::from_u128(0xb01)), name: "Invoices".into(), next: "stu-12, the PDF".into(), state: pb::BoardThemeState::Active as i32, ..Default::default() }),
            task_ids: [12, 15, 11].map(|n| id_bytes(task_id(n))).into(),
            counts: Some(pb::PlanStatusCounts { done: 1, in_progress: 1, needs_decision: 1, ..Default::default() }),
            ..Default::default()
        }],
        lines: vec![
            line(12, pb::TicketStage::Building, "Writing the PDF", 18),
            line(14, pb::TicketStage::Building, "Adding the backoff", 65),
            line(13, pb::TicketStage::Landing, "Waiting for CI", 14),
            line(16, pb::TicketStage::Waiting, "Starts when a slot frees", 1_500),
        ],
        cards: [12, 14, 13, 16, 15, 11, 10].map(|n| { let c = card(n); pb::PlanCard { task_id: c.id, key: c.key, title: c.title, status: c.status } }).into(),
        rulings: vec![pb::BoardRuling {
            id: id_bytes(Uuid::from_u128(0xd01)), workspace_id: id_bytes(support::WORKSPACE), number: 3,
            decision: "Invoices use the ledger's totals, not the page's".into(), why: "The page rounds each line.".into(),
            state: pb::BoardRulingState::Standing as i32, created_at: at - 4 * 3_600_000, ..Default::default()
        }],
        landings: vec![
            landing(12, 13, pb::LandingPhase::WaitingForCi, pb::LandingState::Pushed, "Rate-limit the public API", 14),
            landing(11, 11, pb::LandingPhase::Landed, pb::LandingState::Landed, "Invoice numbers never repeat", 12),
        ],
        agents: vec![
            agent(0xa01, pb::AgentRole::Orchestrator, 1, "", None),
            agent(0xa02, pb::AgentRole::Builder, 2, "Writing the PDF", Some(12)),
            agent(0xa03, pb::AgentRole::Builder, 3, "Adding the backoff", Some(14)),
        ],
        ..Default::default()
    }
}

/// One reply with what an orchestrator's replies have in them.
const REPLY: &str = "Two tickets landed overnight, and **one needs you**.

## Landed

| Ticket | What | Checks |
|---|---|---|
| stu-11 | Invoice numbers never repeat | passed |
| stu-10 | Log in with a passkey | passed |

## Next

1. `stu-12` writes the PDF. Its agent asks to run the tests.
2. `stu-15` waits on your choice of format.

To see the PDF yourself:

```sh
cd worktrees/stu-12-invoice-pdf
make invoice && open out/invoice.pdf
```

More in [the export notes](https://example.com/export).";

const EPOCH: u64 = 1_700_000_000_000_001;
/// The line whose Return starts the load.
const LOAD: &[u8] = b"seq 1 2000000";

fn terminal(n: u8) -> Uuid {
    Uuid::from_u128(support::TERMINAL.as_u128() - 1 + u128::from(n))
}

/// The socket pane `n`'s process listens on for what is typed into it. A
/// short name: a unix socket's path is limited to about a hundred bytes.
fn socket(typed_log: &Path, n: u8) -> PathBuf {
    typed_log.with_file_name(format!("p{n}"))
}

/// What waits on Main, unless it has been answered.
fn waiting(typed_log: &Path) -> NeedsYouList {
    let answered = std::fs::read_to_string(typed_log.with_file_name("answers")).unwrap_or_default();
    let action = |id: &str, title: &str, primary: bool| NeedsYouAction { id: id.into(), title: title.into(), primary, ..Default::default() };
    let task = |n: u32| { let c = card(n); Some(TaskRef { id: c.id, key: c.key, title: c.title, ..Default::default() }) };
    let item = |id: &str, kind: NeedsYouKind, rank: u32, ago: i64, question: &str| {
        let mut item = NeedsYouItem {
            id: id.into(), kind: kind as i32, rank, workspace_id: id_bytes(support::WORKSPACE), workspace_name: "Main".into(),
            question: question.into(), ..Default::default()
        };
        item.since.get_or_insert_default().seconds = now() / 1_000 - ago * 60;
        item
    };
    let mut items = Vec::new();
    if answered.is_empty() {
        items.push(NeedsYouItem {
            task: task(12), ask_id: Some("ask-12".into()), detail: Some("npm test -- invoices".into()),
            terminal: Some(TerminalRef { id: id_bytes(terminal(2)), label: "stu-12 builder".into(), ..Default::default() }),
            actions: vec![action("allow", "Allow", true), action("deny", "Deny", false)],
            ..item("ask:12", NeedsYouKind::Ask, 1, 3, "Run the invoice tests?")
        });
    }
    items.push(NeedsYouItem {
        task: task(15), actions: vec![action("PDF", "PDF", true), action("CSV", "CSV", false)],
        ..item("decision:15", NeedsYouKind::Decision, 2, 42, "Which invoice format first?")
    });
    // As `needs_you.rs` sends a ticket in review: an Open, and no terminal to open.
    items.push(NeedsYouItem {
        task: task(13), detail: Some("+312 −48".into()), actions: vec![action("open", "Open", true)],
        worktree: Some(farcooler_protocol::v1::WorktreeRef { id: id_bytes(tree_id(13)), name: "stu-13-rate-limit".into(), branch: "stu-13-rate-limit".into(), insertions: 312, deletions: 48 }),
        ..item("review:13", NeedsYouKind::Review, 3, 130, "Ready for review")
    });
    NeedsYouList { items }
}

/// The output of `seq 1 2000000`, in frames of about 16 KiB.
fn load(out: Arc<Mutex<std::io::Stdout>>, id: Uuid) {
    std::thread::spawn(move || {
        let mut chunk = Vec::with_capacity(1 << 15);
        for n in 1..=2_000_000u32 {
            chunk.extend_from_slice(format!("{n}\r\n").as_bytes());
            if chunk.len() >= 1 << 14 || n == 2_000_000 {
                let frame = support::output_for(id, &chunk);
                chunk.clear();
                let mut out = out.lock().unwrap();
                if out.write_all(&frame).and_then(|_| out.flush()).is_err() {
                    return;
                }
            }
        }
    });
}

/// A pane's process: a replay, then an echo of what the control session hands
/// it, until the channel closes (stdin ends).
fn pane(typed_log: &Path, n: u8, out: Arc<Mutex<std::io::Stdout>>) {
    let path = socket(typed_log, n);
    let _ = std::fs::remove_file(&path);
    let listener = UnixDatagram::bind(&path).expect("a socket for the pane");
    let id = terminal(n);
    std::thread::spawn(move || {
        let (mut line, mut buf) = (Vec::new(), [0u8; 1 << 12]);
        while let Ok(got) = listener.recv(&mut buf) {
            let mut echo = Vec::new();
            for &byte in &buf[..got] {
                if byte == b'\r' {
                    echo.extend_from_slice(b"\r\n");
                    if line == LOAD {
                        load(out.clone(), id);
                    }
                    line.clear();
                } else {
                    echo.push(byte);
                    line.push(byte);
                }
            }
            let mut out = out.lock().unwrap();
            if out.write_all(&support::output_for(id, &echo)).and_then(|_| out.flush()).is_err() {
                return;
            }
        }
    });
}

fn chat_page() -> farcooler_protocol::v1::AgentRowPage {
    use farcooler_protocol::v1::{AgentRow, AgentRowPage};
    let at = now();
    let kinds = [
        ("turn:a", serde_json::json!({ "Turn": { "prompt": "Morning. What happened overnight?", "origin": "Typed", "outcome": "Finished", "background_running": 0, "activity": "Idle", "started_ms": at - 1_500_000 } })),
        ("tool:1", serde_json::json!({ "Tool": { "name": "Bash", "summary": "Read the landing log", "status": "Done", "started_ms": at - 1_490_000 } })),
        ("tool:2", serde_json::json!({ "Tool": { "name": "Bash", "summary": "List open tickets", "status": "Done", "started_ms": at - 1_480_000 } })),
        ("prose:1", serde_json::json!({ "Prose": { "text": REPLY, "conclusion": true, "at_ms": at - 1_470_000 } })),
    ];
    let rows = kinds.into_iter().enumerate().map(|(ord, (id, kind))| AgentRow {
        id: id.into(), ord: ord as u64, rev: ord as u64 + 1,
        row_json: serde_json::json!({ "ord": ord, "rev": ord + 1, "id": id, "turn": if ord == 0 { None } else { Some("turn:a") }, "provisional": false, "kind": kind }).to_string(),
    }).collect();
    AgentRowPage { epoch: EPOCH, rev: 4, rows, ..Default::default() }
}

fn chat_nothing_new() -> farcooler_protocol::v1::AgentRowChanges {
    farcooler_protocol::v1::AgentRowChanges { epoch: EPOCH, rev: 4, ..Default::default() }
}

fn main() {
    let typed_log = PathBuf::from(std::env::args().nth(1).expect("fake_daemon <typed-log>"));
    let stdout = Arc::new(Mutex::new(std::io::stdout()));
    let mut stdin = std::io::stdin().lock();
    let mut buf = BytesMut::new();
    let mut chunk = [0u8; 1 << 14];
    let mut mine = None;
    loop {
        let Some(env) = framing::decode(&mut buf).expect("a frame") else {
            match stdin.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => buf.extend_from_slice(&chunk[..n]),
            }
            continue;
        };
        let target = |req: &farcooler_protocol::v1::Request| {
            req.target_resource_id.as_deref().and_then(|b| b.last().copied()).filter(|n| (1..=TERMINALS).contains(n))
        };
        let out: Vec<Vec<u8>> = match env.body {
            Some(wire_envelope::Body::ClientHello(_)) => {
                vec![support::envelope(wire_envelope::Body::ServerHello(ServerHello {
                    granted_scope: farcooler_protocol::v1::Scope::Control as i32,
                    selected_protocol_version: farcooler_protocol::PROTOCOL_VERSION,
                    capabilities: vec![
                        capability::TERMINAL_STREAM.to_string(),
                        capability::WORKSTREAMS.to_string(),
                        capability::WORKFLOW_COMMANDS.to_string(),
                        capability::BOARD_PLAN.to_string(),
                        capability::NEEDS_YOU.to_string(),
                        capability::TASKS.to_string(),
                        capability::AGENT_ROWS.to_string(),
                        capability::AGENT_IMAGES.to_string(),
                        capability::TERMINAL_TASK.to_string(),
                        capability::BOARD_ORDER.to_string(),
                        capability::BOARD_RULING_ACTIONS.to_string(),
                        capability::BOARD_RULINGS.to_string(),
                        capability::TERMINAL_INTERRUPT.to_string(),
                        capability::LANDING_LIST.to_string(),
                        capability::AGENT_COMPOSE.to_string(),
                        capability::COMPOSE.to_string(),
                    ],
                    ..Default::default()
                }))]
            }
            Some(wire_envelope::Body::Request(req)) => {
                let mut log = std::fs::OpenOptions::new().create(true).append(true).open(typed_log.with_file_name("methods")).unwrap();
                writeln!(log, "{}", req.method).unwrap();
                match (req.method.as_str(), req.payload.clone()) {
                // Filed by the real transport and answered by nothing.
                ("link.ending", _) | ("link.opening", _) => vec![],
                ("terminal.list", _) => vec![support::answer(
                    &req,
                    result::Value::TerminalList(TerminalList {
                        items: terminals(typed_log.with_file_name("seat-exited").exists()),
                        ..Default::default()
                    }),
                )],
                ("terminal.attach", _) => {
                    let n = target(&req).expect("an attach names a terminal");
                    pane(&typed_log, n, stdout.clone());
                    mine = Some(socket(&typed_log, n));
                    vec![
                        support::answer(&req, result::Value::TerminalAttach(TerminalAttachResult::default())),
                        support::output_for(terminal(n), b"replay$ "),
                    ]
                }
                ("terminal.write", Some(request::Payload::TerminalWrite(w))) => {
                    let hex: String = w.payload.iter().map(|b| format!("{b:02x}")).collect();
                    let mut log = std::fs::OpenOptions::new().create(true).append(true).open(&typed_log).unwrap();
                    writeln!(log, "{hex}").unwrap();
                    if let Some(n) = target(&req) {
                        // A pane nobody is attached to has no socket: its
                        // keystrokes go nowhere, as a detached pane's would.
                        let _ = UnixDatagram::unbound().and_then(|s| s.send_to(&w.payload, socket(&typed_log, n)));
                    }
                    vec![support::answer(&req, result::Value::Empty(Empty {}))]
                }
                // The work screen reads the runner's repository, workspace and checkout lists.
                ("repository.list", _) => vec![support::answer(
                    &req,
                    result::Value::RepositoryList(RepositoryList {
                        items: vec![Repository { id: id_bytes(REPOSITORY), display_name: "Studio".into(), ..Default::default() }],
                        ..Default::default()
                    }),
                )],
                ("worktree.list", _) => vec![support::answer(
                    &req,
                    result::Value::WorktreeList(WorktreeList { items: worktrees(), ..Default::default() }),
                )],
                ("workspace.list", _) => vec![support::answer(
                    &req,
                    result::Value::WorkspaceList(farcooler_protocol::v1::WorkspaceList {
                        items: vec![
                            farcooler_protocol::v1::Workspace {
                                id: id_bytes(support::WORKSPACE),
                                name: "Main".into(),
                                task_prefix: "stu".into(),
                                is_main: true,
                                orchestrator_terminal_id: (!typed_log.with_file_name("seat-exited").exists()).then(|| id_bytes(terminal(1))),
                                repository_id: id_bytes(REPOSITORY),
                                ..Default::default()
                            },
                            farcooler_protocol::v1::Workspace {
                                id: id_bytes(BILLING),
                                name: "Billing".into(),
                                task_prefix: "bil".into(),
                                ordinal: 1,
                                repository_id: id_bytes(REPOSITORY),
                                ..Default::default()
                            },
                            farcooler_protocol::v1::Workspace {
                                id: id_bytes(SANDBOX),
                                name: "Sandbox".into(),
                                task_prefix: "box".into(),
                                ordinal: 2,
                                repository_id: id_bytes(REPOSITORY),
                                ..Default::default()
                            },
                        ],
                    }),
                )],
                ("plan.get", Some(request::Payload::PlanGet(get))) => vec![support::answer(&req, result::Value::Plan(
                    if get.workspace_id == id_bytes(support::WORKSPACE) { the_plan() } else { Default::default() },
                ))],
                ("workflow.drafts", _) => vec![support::answer(&req, result::Value::WorkflowReply(farcooler_protocol::v1::WorkflowReply {
                    schema: 1, json: serde_json::json!({ "drafts": [] }).to_string(), ..Default::default()
                }))],
                ("workflow.get", Some(request::Payload::WorkflowCommand(_))) => {
                    let workspace = Uuid::from_slice(req.target_resource_id.as_deref().unwrap()).unwrap();
                    let json = serde_json::json!({
                        "state": workflow_state(workspace),
                        "context": {
                            "capabilities": {
                                "workspace": workspace.to_string(), "epoch": 1,
                                "inspect": true, "controller": false, "decision_principal": null,
                            },
                            "binding": "fixture",
                        },
                    });
                    vec![support::answer(&req, result::Value::WorkflowReply(farcooler_protocol::v1::WorkflowReply {
                        schema: 1, json: json.to_string(),
                    }))]
                }
                ("host.health", _) => vec![support::answer(&req, result::Value::Host(farcooler_protocol::v1::Host {
                    id: id_bytes(Uuid::from_u128(1)), ..Default::default()
                }))],
                ("task.list", Some(request::Payload::TaskList(list))) => {
                    let items = if list.workspace_id.as_deref() == Some(support::WORKSPACE.as_bytes()) {
                        board().into_iter().map(|row| card(row.0)).filter(|c| list.status == 0 || c.status == list.status).collect()
                    } else {
                        Vec::new()
                    };
                    vec![support::answer(&req, result::Value::TaskList(farcooler_protocol::v1::TaskList {
                        items, ..Default::default()
                    }))]
                }
                // A link names its ticket by key, or by the one it had in another workspace.
                ("task.get_by_key", Some(request::Payload::TaskGetByKey(asked))) => {
                    let items = board().into_iter().map(|row| card(row.0)).filter(|c| c.key.eq_ignore_ascii_case(&asked.key)).collect();
                    vec![support::answer(&req, result::Value::TaskList(farcooler_protocol::v1::TaskList {
                        items, ..Default::default()
                    }))]
                }
                ("task.get", _) => {
                    let n = req.target_resource_id.as_deref().and_then(number_of).unwrap_or(12);
                    vec![support::answer(&req, result::Value::TaskDetail(card_detail(n)))]
                }
                ("task.note", Some(request::Payload::TaskNoteAppend(n))) => {
                    let mut log = std::fs::OpenOptions::new().create(true).append(true).open(typed_log.with_file_name("notes")).unwrap();
                    writeln!(log, "{} {}", n.kind, n.body).unwrap();
                    vec![support::answer(&req, result::Value::TaskNote(Default::default()))]
                }
                ("agent.rows", _) => vec![support::answer(&req, result::Value::AgentRowPage(chat_page()))],
                ("agent.rows_follow", _) => {
                    // Held a moment, off this loop: the control session must
                    // go on answering keystrokes while a conversation waits.
                    let (out, done) = (stdout.clone(), support::answer(&req, result::Value::AgentRowChanges(chat_nothing_new())));
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(800));
                        let mut out = out.lock().unwrap();
                        let _ = out.write_all(&done).and_then(|_| out.flush());
                    });
                    continue;
                }
                ("terminal.compose", Some(request::Payload::AgentPrompt(p))) => {
                    use farcooler_protocol::v1::agent_prompt_block::Content;
                    let mut text = String::new();
                    let mut images = std::fs::OpenOptions::new().create(true).append(true).open(typed_log.with_file_name("images")).unwrap();
                    for block in p.blocks {
                        match block.content {
                            Some(Content::Text(t)) => text = t,
                            Some(Content::Image(i)) => writeln!(images, "{} {}", i.mime_type, i.data.len()).unwrap(),
                            _ => {}
                        }
                    }
                    let mut log = std::fs::OpenOptions::new().create(true).append(true).open(typed_log.with_file_name("composed")).unwrap();
                    writeln!(log, "{text}").unwrap();
                    vec![support::answer(&req, result::Value::TerminalTold(farcooler_protocol::v1::TerminalTold { queued: false }))]
                }
                ("needs_you.list", _) => vec![support::answer(&req, result::Value::NeedsYouList(waiting(&typed_log)))],
                ("terminal.agent_answer", Some(request::Payload::AgentAnswer(a))) => {
                    let mut log = std::fs::OpenOptions::new().create(true).append(true).open(typed_log.with_file_name("answers")).unwrap();
                    writeln!(log, "{} {}", a.request_id, a.option_id).unwrap();
                    vec![support::answer(&req, result::Value::Terminal(Terminal { id: a.terminal_id, ..Default::default() }))]
                }
                ("terminal.resize", _) => vec![support::answer(&req, result::Value::Empty(Empty {}))],
                ("terminal.writer", _) => vec![support::refusal(&req, ErrorCode::CapabilityUnsupported, "a newer Far Cooler")],
                // The page's liveness probe (ov-772): a link that never
                // answers it is given up on after nine quiet seconds.
                ("daemon.version", _) => {
                    let slow = std::fs::read_to_string(typed_log.with_file_name("slow")).ok();
                    if let Some(ms) = slow.and_then(|ms| ms.trim().parse().ok()) {
                        std::thread::sleep(std::time::Duration::from_millis(ms));
                    }
                    vec![support::answer(
                        &req,
                        result::Value::DaemonVersion(farcooler_protocol::v1::DaemonVersion { daemon_version: "fake".into(), ..Default::default() }),
                    )]
                }
                _ => vec![support::refusal(&req, ErrorCode::CapabilityUnsupported, "a newer Far Cooler")],
            }},
            _ => continue,
        };
        let mut stdout = stdout.lock().unwrap();
        for frame in out {
            stdout.write_all(&frame).unwrap();
        }
        stdout.flush().unwrap();
    }
    if let Some(path) = mine {
        let _ = std::fs::remove_file(path);
    }
}
