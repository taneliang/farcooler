//! A fake `farcoolerd --stdio` for the browser check
//! (`services/web/test/browser/app-host.mjs`), run by a real sshd as a Key A
//! line's forced command.
//!
//! The browser's key is a passkey, and only a real sshd verifies a passkey's
//! `webauthn-sk` signature, so the check puts one in front of this rather than
//! `tests/support`'s russh server. sshd starts one of these per channel: the
//! control session (hello, `terminal.list`, `terminal.write`,
//! `terminal.resize`) and each pane's stream (`terminal.attach`, answered with
//! a replay). Each `terminal.write` is appended, as hex, to the file named by
//! the one argument. Never a real runner: nothing here touches a shell.
//!
//! **Twelve terminals** (ids ending 01 to 0c), so the check can open more
//! panes than a connection has channels (ov-774).
//!
//! **A write reaches its pane, as the real daemon's does.** The control
//! session and a pane's stream are different processes here, as they are for
//! the real daemon's `--stdio` relays, so the control session hands each write
//! to the pane's process through a datagram socket in a directory beside the
//! typed log. The pane echoes it. A line typed as `seq 1 2000000` and sent
//! with Return starts the output that command would make (2,000,000 lines),
//! which is how the check loads one pane while it types in another.
//!
//! **One ask waiting** (ov-861), named for the runner (`fake_daemon <typed-log>
//! <runner>`), so the check can run two runners and see each one's item and
//! which of them an answer reached. `terminal.agent_answer` appends the ask's
//! id and the option to `answers` beside the typed log, and the ask is gone
//! from the next `needs_you.list`.
//!
//! **Workspaces** (ov-871, ov-1445): terminals 1 to 12 work for Main, 13 (a shell)
//! and 14 (an agent) for Billing, which has a plan of its own with a ticket on
//! one card (`bil-7`, a task with notes). Sandbox has no terminals. Each item Needs You lists names its
//! workspace. A file called `blocked` beside the typed log adds a blocked agent
//! in Billing, on the ticket `box-1`, that offers only Open. A file called `billing` beside the typed log adds Billing's two
//! items, an ask and a decision on that task; the decision's answer is a
//! `task.note` and is appended to `notes` beside the typed log. `terminal.compose`
//! appends its text to `composed` and each image's type and size to `images`.
//! An agent's conversation is one turn and a reply.
//!
//! **Stopped work** (ov-1896): a file called `stopped` beside the typed log adds, in Main, a failed `stu-9 builder`, an
//! exited `stu-7 builder` and an exited orchestrator. `terminal.restart` appends the terminal's title to `restarted`,
//! and it runs from then on; `stu-9`'s is refused. With `seat-gone` there is no orchestrator until
//! `workspace.start_orchestrator`, which writes the harness to `started`.
//!
//! **Files** (ov-1895): a file called `uploads` beside the typed log makes it a
//! runner that takes files uploaded first (`terminal.paste_file`), each logged
//! in `images` or, by name, in `files` when a compose names it; Billing's agent
//! is its orchestrator; and the
//! conversation gains a call, two files the agent sent, and a reply in Markdown
//! that names one of them.
//!
//! **A busy runner** (ov-1513): a file called `slow` beside the typed log holds
//! a number of milliseconds each `daemon.version` waits before it is answered,
//! with everything behind it, as on a runner that queues its probe.
//!
//! **Session keys** (ov-1688): a file called `session-keys` beside the typed
//! log makes it a runner that takes them (ov-1899): `client.enroll_session`
//! writes the key's line to `authorized_keys` beside the typed log, for sshd
//! to take at the next login. The passkey's signature is not checked.
//!
//! **History** (ov-1688): a file called `history` beside the typed log makes a
//! pane keep what it echoes and send it again to whoever attaches next, after
//! the usual replay, as the real runner sends a pane's history.
//!
//!   fake_daemon <typed-log> [runner]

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
const TERMINALS: u8 = 14;
/// The first of Billing's terminals.
const BILLING_FROM: u8 = 13;
/// Billing's id, and its decision's task.
const BILLING: Uuid = Uuid::from_u128(0x0199_0000_0000_7000_8000_0000_0000_00a2);
const REPOSITORY: Uuid = Uuid::from_u128(0x0199_0000_0000_7000_8000_0000_0000_00a3);
const SANDBOX: Uuid = Uuid::from_u128(0x0199_0000_0000_7000_8000_0000_0000_00a4);
const TASK: Uuid = Uuid::from_u128(0x0199_0000_0000_7000_8000_0000_0000_0d01);
const TREE: Uuid = Uuid::from_u128(0x0199_0000_0000_7000_8000_0000_0000_0e01);
/// The ticket of the agent that is blocked, once `blocked` exists.
const BOX: Uuid = Uuid::from_u128(0x0199_0000_0000_7000_8000_0000_0000_0d02);

fn id_bytes(id: Uuid) -> Bytes {
    Bytes::copy_from_slice(id.as_bytes())
}

/// The workspace terminal `n` works for.
fn workspace(n: u8) -> Uuid {
    if n >= BILLING_FROM { BILLING } else { support::WORKSPACE }
}

fn title(n: u8) -> String {
    match n {
        13 => "billing shell".into(),
        14 => "billing agent".into(),
        n => format!("shell {n}"),
    }
}

/// An agent's conversation, as the projector's rows: a turn and a reply.
const TURN: &str = r#"{"ord":0,"rev":1,"id":"turn:a","turn":null,"provisional":false,"kind":{"Turn":{"prompt":"Add the invoice PDF export","origin":"Typed","outcome":null,"background_running":0,"activity":"Idle"}}}"#;
const PROSE: &str = r#"{"ord":1,"rev":2,"id":"prose:1","turn":"turn:a","provisional":false,"kind":{"Prose":{"text":"The export is written. Tell me what to change.","conclusion":false,"at_ms":null}}}"#;
const EPOCH: u64 = 1_700_000_000_000_001;
/// The line whose Return starts the load.
const LOAD: &[u8] = b"seq 1 2000000";

fn terminal(n: u8) -> Uuid {
    Uuid::from_u128(support::TERMINAL.as_u128() - 1 + u128::from(n))
}

/// The stopped terminals of ov-1896, by the number that names each.
const STOPPED: [(u8, &str, TerminalRole, TerminalState); 3] = [
    (15, "stu-9 builder", TerminalRole::Agent, TerminalState::Error),
    (16, "stu-7 builder", TerminalRole::Agent, TerminalState::Exited),
    (17, "seat", TerminalRole::Orchestrator, TerminalState::Exited),
];

fn one(n: u8, title: &str, role: TerminalRole, state: TerminalState) -> Terminal {
    Terminal {
        id: id_bytes(terminal(n)),
        title: title.into(),
        state: state as i32,
        columns: 80,
        rows: 24,
        workspace_id: Some(id_bytes(support::WORKSPACE)),
        role: role as i32,
        ..Default::default()
    }
}

/// Main's stopped work, once `stopped` exists, as the restarts and the start since have left it.
fn stopped(typed_log: &Path) -> Vec<Terminal> {
    let read = |name: &str| std::fs::read_to_string(typed_log.with_file_name(name)).unwrap_or_default();
    if !typed_log.with_file_name("stopped").exists() {
        return Vec::new();
    }
    let restarted = read("restarted");
    let gone = typed_log.with_file_name("seat-gone").exists();
    let mut items: Vec<Terminal> = STOPPED
        .into_iter()
        .filter(|(_, _, role, _)| !(gone && *role == TerminalRole::Orchestrator))
        .map(|(n, title, role, state)| one(n, title, role, if restarted.lines().any(|l| l == title) { TerminalState::Running } else { state }))
        .collect();
    if gone && !read("started").is_empty() {
        items.push(one(18, "seat", TerminalRole::Orchestrator, TerminalState::Running));
    }
    items
}

/// The socket pane `n`'s process listens on for what is typed into it. A
/// short name: a unix socket's path is limited to about a hundred bytes.
fn socket(typed_log: &Path, n: u8) -> PathBuf {
    typed_log.with_file_name(format!("p{n}"))
}

/// What waits on this runner, unless it has been answered: its ask for Main,
/// and, once `billing` exists, Billing's ask and its decision.
fn waiting(typed_log: &Path, runner: &str) -> NeedsYouList {
    let answered = std::fs::read_to_string(typed_log.with_file_name("answers")).unwrap_or_default();
    let noted = std::fs::read_to_string(typed_log.with_file_name("notes")).unwrap_or_default();
    let action = |id: &str, title: &str, primary: bool| NeedsYouAction { id: id.into(), title: title.into(), primary, ..Default::default() };
    let mut items = Vec::new();
    let ask = format!("ask-{runner}");
    if !answered.lines().any(|l| l.split(' ').next() == Some(ask.as_str())) {
        items.push(NeedsYouItem {
            id: format!("ask:{runner}"),
            kind: NeedsYouKind::Ask as i32,
            rank: 1,
            workspace_id: id_bytes(support::WORKSPACE),
            workspace_name: "Main".into(),
            question: format!("Run the tests on {runner}?"),
            ask_id: Some(ask),
            terminal: Some(TerminalRef { id: id_bytes(terminal(1)), label: "shell 1".into(), ..Default::default() }),
            actions: vec![action("allow", "Allow", true), action("deny", "Deny", false)],
            ..Default::default()
        });
    }
    if typed_log.with_file_name("billing").exists() {
        if !answered.lines().any(|l| l.split(' ').next() == Some("ask-billing")) {
            items.push(NeedsYouItem {
                id: "ask:billing".into(),
                kind: NeedsYouKind::Ask as i32,
                rank: 2,
                workspace_id: id_bytes(BILLING),
                workspace_name: "Billing".into(),
                question: "Run the invoice tests?".into(),
                ask_id: Some("ask-billing".into()),
                terminal: Some(TerminalRef { id: id_bytes(terminal(BILLING_FROM)), label: "billing shell".into(), ..Default::default() }),
                actions: vec![action("allow", "Allow", true), action("deny", "Deny", false)],
                ..Default::default()
            });
        }
        let answer = format!("{} ", farcooler_protocol::v1::TaskNoteKind::Answer as i32);
        if !noted.lines().any(|line| line.starts_with(&answer)) {
            items.push(NeedsYouItem {
                id: "decision:billing".into(),
                kind: NeedsYouKind::Decision as i32,
                rank: 3,
                workspace_id: id_bytes(BILLING),
                workspace_name: "Billing".into(),
                // The wait line, as the runner writes a decision's question (ov-1977: `wait_line::WaitLine::row_text`).
                question: "Which invoice format first? · owner decides: PDF or CSV".into(),
                task: Some(TaskRef { id: id_bytes(TASK), key: "bil-7".into(), title: "Invoice export".into(), ..Default::default() }),
                actions: vec![action("PDF", "PDF", true), action("CSV", "CSV", false)],
                ..Default::default()
            });
        }
    }
    // A blocked agent offers only Open. It is in Billing, so Main opens it across workspaces.
    if let Ok(marker) = typed_log.with_file_name("blocked").metadata() {
        let since = marker.modified().unwrap().duration_since(std::time::UNIX_EPOCH).unwrap();
        let mut blocked = NeedsYouItem {
            id: format!("blocked:{runner}"),
            kind: NeedsYouKind::Blocked as i32,
            rank: 4,
            workspace_id: id_bytes(BILLING),
            workspace_name: "Billing".into(),
            question: format!("No disk left on {runner}"),
            task: Some(TaskRef { id: id_bytes(BOX), key: "box-1".into(), title: "Box image".into(), ..Default::default() }),
            terminal: Some(TerminalRef { id: id_bytes(terminal(BILLING_FROM)), label: "billing shell".into(), ..Default::default() }),
            actions: vec![action("open", "Open", true)],
            ..Default::default()
        };
        blocked.since.get_or_insert_default().seconds = since.as_secs() as i64;
        items.push(blocked);
    }
    // What rows open (ov-1894): Billing's asking terminal is bil-7's agent, and bil-7 is also in review, its
    // changes in a worktree.
    if typed_log.with_file_name("rows").exists() {
        if let Some(ask) = items.iter_mut().find(|i| i.id == "ask:billing") {
            ask.task = Some(TaskRef { id: id_bytes(TASK), key: "bil-7".into(), title: "Invoice export".into(), ..Default::default() });
        }
        items.push(NeedsYouItem {
            id: "review:billing".into(),
            kind: NeedsYouKind::Review as i32,
            rank: 5,
            workspace_id: id_bytes(BILLING),
            workspace_name: "Billing".into(),
            question: "Ready for review".into(),
            task: Some(TaskRef { id: id_bytes(TASK), key: "bil-7".into(), title: "Invoice export".into(), ..Default::default() }),
            worktree: Some(farcooler_protocol::v1::WorktreeRef { id: id_bytes(TREE), insertions: 1, ..Default::default() }),
            actions: vec![action("open", "Open", false)],
            ..Default::default()
        });
    }
    NeedsYouList { items }
}

/// The review's branch: one new file, and its patch.
fn change_set() -> farcooler_protocol::v1::ChangeSet {
    use farcooler_protocol::v1 as pb;
    pb::ChangeSet {
        worktree_id: id_bytes(TREE),
        version: 1,
        branch: "bil-7".into(),
        base_ref: "main".into(),
        base_commit: "a".repeat(40),
        head_commit: "b".repeat(40),
        files: vec![pb::FileChange { path: "export.rs".into(), status: pb::FileStatus::Added as i32, insertions: 1, ..Default::default() }],
        insertions: 1,
        ..Default::default()
    }
}

fn file_diff() -> farcooler_protocol::v1::FileDiff {
    use farcooler_protocol::v1 as pb;
    pb::FileDiff {
        path: "export.rs".into(),
        hunks: vec![pb::Hunk {
            header: "@@ -0,0 +1 @@".into(),
            new_start: 1,
            new_lines: 1,
            lines: vec![pb::DiffLine { kind: pb::DiffLineKind::Added as i32, new_no: Some(1), text: "fn write_the_pdf() {}".into(), ..Default::default() }],
            ..Default::default()
        }],
        change_set_version: 1,
        base_commit: "a".repeat(40),
        head_commit: "b".repeat(40),
        ..Default::default()
    }
}

/// The blocked agent's ticket, which says which runner it was read from.
fn box_detail(runner: &str) -> farcooler_protocol::v1::TaskDetail {
    use farcooler_protocol::v1 as pb;
    pb::TaskDetail {
        task: Some(pb::Task {
            id: id_bytes(BOX),
            key: "box-1".into(),
            title: "Box image".into(),
            intent: format!("The image is built on {runner}."),
            status: pb::TaskStatus::InProgress as i32,
            workspace_id: id_bytes(BILLING),
            ..Default::default()
        }),
        ..Default::default()
    }
}

/// Billing's task, with a note.
fn task_detail() -> farcooler_protocol::v1::TaskDetail {
    use farcooler_protocol::v1 as pb;
    pb::TaskDetail {
        task: Some(pb::Task {
            id: id_bytes(TASK),
            key: "bil-7".into(),
            title: "Invoice export".into(),
            intent: "Customers download an invoice as a file.".into(),
            status: pb::TaskStatus::InProgress as i32,
            workspace_id: id_bytes(BILLING),
            acceptance: vec![
                pb::TaskAcceptanceItem { id: Bytes::from_static(&[3; 16]), text: "A PDF opens in Preview".into(), met: true },
                pb::TaskAcceptanceItem { id: Bytes::from_static(&[4; 16]), text: "A CSV opens in Numbers".into(), met: false },
            ],
            ..Default::default()
        }),
        notes: vec![pb::TaskNote {
            id: Bytes::from_static(&[5; 16]),
            task_id: id_bytes(TASK),
            kind: pb::TaskNoteKind::Question as i32,
            actor: "orchestrator".into(),
            at: 1_800_000_000_000,
            body: "PDF or CSV first?".into(),
            ..Default::default()
        }],
        ..Default::default()
    }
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
/// What pane `n` has echoed, on a runner that keeps history.
fn history(typed_log: &Path, n: u8) -> PathBuf {
    typed_log.with_file_name(format!("h{n}"))
}

/// Take `key` as a session key: a line sshd reads at the next login, running
/// this same program.
fn enroll_session(typed_log: &Path, key: &str) -> farcooler_protocol::v1::ClientEnrollSessionResult {
    let dir = std::env::current_dir().expect("the sshd directory");
    let program = std::env::current_exe().expect("this program");
    let line = format!("restrict,command=\"cd '{}' && '{}' typed\" {key}\n", dir.display(), program.display());
    let keys = typed_log.with_file_name("authorized_keys");
    std::fs::OpenOptions::new().append(true).open(keys).and_then(|mut f| f.write_all(line.as_bytes())).expect("authorized_keys");
    let week = std::time::Duration::from_secs(7 * 24 * 60 * 60);
    let expires_at = (std::time::SystemTime::now() + week).duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    let fingerprint = farcooler_ceremony::fingerprint(key).expect("a public key line");
    farcooler_protocol::v1::ClientEnrollSessionResult {
        key: Some(farcooler_protocol::v1::BrowserSessionKey { fingerprint, expires_at, ..Default::default() }),
    }
}

fn pane(typed_log: &Path, n: u8, out: Arc<Mutex<std::io::Stdout>>) {
    let path = socket(typed_log, n);
    let _ = std::fs::remove_file(&path);
    let listener = UnixDatagram::bind(&path).expect("a socket for the pane");
    let id = terminal(n);
    let history = typed_log.with_file_name("history").exists().then(|| history(typed_log, n));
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
            if let Some(kept) = &history {
                let _ = std::fs::OpenOptions::new().create(true).append(true).open(kept).and_then(|mut f| f.write_all(&echo));
            }
            let mut out = out.lock().unwrap();
            if out.write_all(&support::output_for(id, &echo)).and_then(|_| out.flush()).is_err() {
                return;
            }
        }
    });
}

/// What the conversation gains with `uploads`: a call with its detail, a send
/// of a picture and a log, and a reply that shows the picture.
const CALL: &str = r#"{"ord":2,"rev":2,"id":"tool:1","turn":"turn:a","provisional":false,"kind":{"Tool":{"name":"Bash","status":"Done","summary":"Render the invoice","input":"render invoice.png","result":"wrote invoice.png","diff":[]}}}"#;
const SENT: &str = r#"{"ord":3,"rev":2,"id":"tool:2","turn":"turn:a","provisional":false,"kind":{"Tool":{"name":"SendUserFile","status":"Done","summary":"invoice.png","diff":[],"sent":{"caption":"The first page, and its log.","files":[
  {"name":"invoice.png","mime":"image/png","size":70,"size_words":"70 bytes","image":true,"auto":true,"fetchable":true},
  {"name":"invoice.log","mime":"text/plain","size":18,"size_words":"18 bytes","image":false,"auto":false,"fetchable":true}]}}}}"#;
const REPLY: &str = r#"{"ord":4,"rev":2,"id":"prose:2","turn":"turn:a","provisional":false,"kind":{"Prose":{"text":"It has **two** pages:\n\n![First page](/work/invoice.png)","conclusion":false,"at_ms":null,"images":[
  {"src":"/work/invoice.png","row":"tool:2","index":0,"name":"invoice.png","mime":"image/png","size":70,"size_words":"70 bytes","image":true,"auto":true,"fetchable":true}]}}}"#;
/// The sent picture: one pixel.
const PIXEL: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89, 0, 0, 0, 0x0d, 0x49,
    0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0xfc, 0xcf, 0xc0, 0x50, 0x0f, 0, 4, 0x85, 1, 0x80, 0x84, 0xa9, 0x8c, 0x21, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
];

fn chat_page(files: bool) -> farcooler_protocol::v1::AgentRowPage {
    use farcooler_protocol::v1::{AgentRow, AgentRowPage};
    let row = |id: &str, ord: u64, rev: u64, json: &str| AgentRow { id: id.into(), ord, rev, row_json: json.into() };
    let mut rows = vec![row("turn:a", 0, 1, TURN), row("prose:1", 1, 2, PROSE)];
    if files {
        rows.extend([row("tool:1", 2, 2, CALL), row("tool:2", 3, 2, SENT), row("prose:2", 4, 2, REPLY)]);
    }
    AgentRowPage { epoch: EPOCH, rev: 2, rows, ..Default::default() }
}

fn chat_nothing_new() -> farcooler_protocol::v1::AgentRowChanges {
    farcooler_protocol::v1::AgentRowChanges { epoch: EPOCH, rev: 2, ..Default::default() }
}

fn main() {
    let typed_log = PathBuf::from(std::env::args().nth(1).expect("fake_daemon <typed-log>"));
    let runner = std::env::args().nth(2).unwrap_or_else(|| "studio".into());
    let stdout = Arc::new(Mutex::new(std::io::stdout()));
    let mut stdin = std::io::stdin().lock();
    let mut buf = BytesMut::new();
    let mut chunk = [0u8; 1 << 14];
    // Each whole file uploaded for a compose to name, by its transfer: its type and size.
    let mut staged = std::collections::HashMap::new();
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
                        capability::PLAN_SECTIONS.to_string(),
                        capability::NEEDS_YOU.to_string(),
                        capability::TASKS.to_string(),
                        capability::AGENT_ROWS.to_string(),
                        capability::AGENT_COMPOSE.to_string(),
                        capability::COMPOSE.to_string(),
                        capability::CHANGES.to_string(),
                    ]
                    .into_iter()
                    .chain(
                        [capability::AGENT_FILES, capability::COMPOSE_UPLOAD, capability::COMPOSE_FILES]
                            .into_iter()
                            .filter(|_| typed_log.with_file_name("uploads").exists())
                            .map(str::to_string),
                    )
                    .chain(typed_log.with_file_name("session-keys").exists().then(|| capability::SESSION_KEYS.to_string()))
                    .collect(),
                    ..Default::default()
                }))]
            }
            Some(wire_envelope::Body::Request(req)) => match (req.method.as_str(), req.payload.clone()) {
                // Filed by the real transport and answered by nothing.
                ("link.ending", _) | ("link.opening", _) => vec![],
                ("terminal.list", _) => vec![support::answer(
                    &req,
                    result::Value::TerminalList(TerminalList {
                        items: (1..=TERMINALS)
                            .map(|n| Terminal {
                                id: Bytes::copy_from_slice(terminal(n).as_bytes()),
                                title: if n == BILLING_FROM && typed_log.with_file_name("rows").exists() { "bil-7 builder".into() } else { title(n) },
                                state: TerminalState::Running as i32,
                                columns: 80,
                                rows: 24,
                                workspace_id: Some(id_bytes(workspace(n))),
                                role: if n == 14 && typed_log.with_file_name("uploads").exists() { TerminalRole::Orchestrator as i32 } else if n == 14 || (n == BILLING_FROM && (typed_log.with_file_name("rows").exists() || typed_log.with_file_name("several").exists())) { TerminalRole::Agent as i32 } else { TerminalRole::Shell as i32 },
                                // ov-1757: with `several`, Billing's two are agents on its one ticket.
                                task_id: (n >= BILLING_FROM && typed_log.with_file_name("several").exists()).then(|| id_bytes(TASK)),
                                ..Default::default()
                            })
                            .chain(stopped(&typed_log))
                            .collect(),
                        ..Default::default()
                    }),
                )],
                ("terminal.restart", _) => {
                    let id = req.target_resource_id.clone().unwrap_or_default();
                    let found = STOPPED.into_iter().find(|(n, ..)| id == id_bytes(terminal(*n)));
                    match found {
                        Some((15, ..)) => vec![support::refusal(&req, ErrorCode::OperationFailed, "terminal_state_changed")],
                        Some((n, title, role, _)) => {
                            let mut log = std::fs::OpenOptions::new().create(true).append(true).open(typed_log.with_file_name("restarted")).unwrap();
                            writeln!(log, "{title}").unwrap();
                            vec![support::answer(&req, result::Value::Terminal(one(n, title, role, TerminalState::Running)))]
                        }
                        None => vec![support::refusal(&req, ErrorCode::NotFound, "")],
                    }
                }
                ("workspace.start_orchestrator", Some(request::Payload::WorkspaceStartOrchestrator(start))) => {
                    std::fs::write(typed_log.with_file_name("started"), format!("{}\n", start.harness)).unwrap();
                    vec![support::answer(&req, result::Value::Terminal(one(18, "seat", TerminalRole::Orchestrator, TerminalState::Running)))]
                }
                ("terminal.attach", _) => {
                    let n = target(&req).expect("an attach names a terminal");
                    pane(&typed_log, n, stdout.clone());
                    mine = Some(socket(&typed_log, n));
                    let mut replay = b"replay$ ".to_vec();
                    replay.extend(std::fs::read(history(&typed_log, n)).unwrap_or_default());
                    vec![
                        support::answer(&req, result::Value::TerminalAttach(TerminalAttachResult::default())),
                        support::output_for(terminal(n), &replay),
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
                ("client.enroll_session", Some(request::Payload::ClientEnrollSession(p))) => {
                    vec![support::answer(&req, result::Value::ClientEnrollSession(enroll_session(&typed_log, &p.public_key)))]
                }
                // The work screen reads the runner's repository, workspace and checkout lists.
                ("repository.list", _) => vec![support::answer(
                    &req,
                    result::Value::RepositoryList(RepositoryList {
                        items: vec![Repository { id: id_bytes(REPOSITORY), display_name: "Studio".into(), ..Default::default() }],
                        ..Default::default()
                    }),
                )],
                ("worktree.list", _) => {
                    let items = if typed_log.with_file_name("rows").exists() {
                        vec![farcooler_protocol::v1::Worktree {
                            id: id_bytes(TREE),
                            repository_id: id_bytes(REPOSITORY),
                            task_name: "bil-7".into(),
                            branch: "bil-7".into(),
                            state: farcooler_protocol::v1::WorktreeState::Ready as i32,
                            workspace_id: Some(id_bytes(BILLING)),
                            ..Default::default()
                        }]
                    } else {
                        Vec::new()
                    };
                    vec![support::answer(&req, result::Value::WorktreeList(WorktreeList { items }))]
                }
                ("changes.change_set", _) => vec![support::answer(&req, result::Value::ChangeSet(change_set()))],
                ("changes.file_diff", _) => vec![support::answer(&req, result::Value::FileDiff(file_diff()))],
                ("workspace.list", _) => vec![support::answer(
                    &req,
                    result::Value::WorkspaceList(farcooler_protocol::v1::WorkspaceList {
                        items: vec![
                            farcooler_protocol::v1::Workspace {
                                id: id_bytes(support::WORKSPACE),
                                name: "Main".into(),
                                task_prefix: "stu".into(),
                                is_main: true,
                                repository_id: id_bytes(REPOSITORY),
                                ..Default::default()
                            },
                            farcooler_protocol::v1::Workspace {
                                id: id_bytes(BILLING),
                                name: "Billing".into(),
                                task_prefix: "bil".into(),
                                former_prefixes: vec!["pay".into()],
                                ordinal: 1,
                                repository_id: id_bytes(REPOSITORY),
                                // As the list's role below says: an agent until the runner takes files.
                                orchestrator_terminal_id: typed_log.with_file_name("uploads").exists().then(|| id_bytes(terminal(14))),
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
                // Main's board has one initiative; Billing's has one in motion, a builder at its ticket, a ticket to
                // start after it, and two agent slots of which the builder has one.
                ("plan.sections", Some(request::Payload::PlanSections(ask))) => {
                    use farcooler_protocol::v1 as pb;
                    let billing = ask.workspace_id == id_bytes(BILLING);
                    let initiative = |id: u128, name: &str, next: &str, counts: pb::PlanStatusCounts| pb::PlanInitiative {
                        theme_id: id_bytes(Uuid::from_u128(id)),
                        name: name.into(),
                        next: next.into(),
                        counts: Some(counts),
                        ..Default::default()
                    };
                    let mut sections = pb::PlanSections {
                        running: Some(pb::PlanRunning { digest: 1, slots_used: Some(0), slots: Some(2), tickets: Vec::new() }),
                        next: Some(pb::PlanNext { digest: 2, tickets: Vec::new(), total: 0 }),
                        initiatives: Some(pb::PlanInitiatives {
                            digest: 3,
                            initiatives: vec![initiative(0xb01, "Visual language", "Frosted window plane", pb::PlanStatusCounts { backlog: 2, ..Default::default() })],
                        }),
                        rulings: Some(pb::PlanRulings { digest: 4, ..Default::default() }),
                    };
                    if billing {
                        sections.running = Some(pb::PlanRunning {
                            digest: 5,
                            slots_used: Some(1),
                            slots: Some(2),
                            tickets: vec![pb::PlanTicket {
                                task_id: id_bytes(TASK),
                                key: "bil-7".into(),
                                title: "Invoice export".into(),
                                status: pb::TaskStatus::InProgress as i32,
                                agent_role: pb::AgentRole::Builder as i32,
                                doing: "Writing the PDF".into(),
                                ..Default::default()
                            }],
                        });
                        sections.next = Some(pb::PlanNext {
                            digest: 6,
                            tickets: vec![pb::PlanTicket {
                                task_id: id_bytes(Uuid::from_u128(0xd08)),
                                key: "bil-8".into(),
                                title: "Send it by mail".into(),
                                status: pb::TaskStatus::Todo as i32,
                                after: vec!["bil-7".into()],
                                ..Default::default()
                            }],
                            total: 1,
                        });
                        sections.initiatives = Some(pb::PlanInitiatives {
                            digest: 7,
                            initiatives: vec![initiative(0xb02, "Invoices", "PDF export", pb::PlanStatusCounts { done: 1, in_progress: 1, ..Default::default() })],
                        });
                    }
                    // As the runner does: a section the caller holds isn't sent again.
                    sections.running = sections.running.filter(|s| s.digest != ask.running);
                    sections.next = sections.next.filter(|s| s.digest != ask.next);
                    sections.initiatives = sections.initiatives.filter(|s| s.digest != ask.initiatives);
                    sections.rulings = sections.rulings.filter(|s| s.digest != ask.rulings);
                    vec![support::answer(&req, result::Value::PlanSections(sections))]
                }
                ("workflow.get", Some(request::Payload::WorkflowCommand(_))) => {
                    let workspace = Uuid::from_slice(req.target_resource_id.as_deref().unwrap()).unwrap();
                    let json = serde_json::json!({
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
                    let items = if list.workspace_id.as_deref() == Some(BILLING.as_bytes()) {
                        task_detail().task.into_iter().collect()
                    } else {
                        Vec::new()
                    };
                    vec![support::answer(&req, result::Value::TaskList(farcooler_protocol::v1::TaskList {
                        items, ..Default::default()
                    }))]
                }
                // A link names its ticket by key, or by the one it had in another workspace.
                ("task.get_by_key", Some(request::Payload::TaskGetByKey(asked))) => {
                    let known = ["bil-7", "pay-7"].iter().any(|key| asked.key.eq_ignore_ascii_case(key));
                    let items = known.then(|| task_detail().task).flatten().into_iter().collect();
                    vec![support::answer(&req, result::Value::TaskList(farcooler_protocol::v1::TaskList {
                        items, ..Default::default()
                    }))]
                }
                ("task.get", _) if req.target_resource_id.as_deref() == Some(BOX.as_bytes().as_slice()) =>
                    vec![support::answer(&req, result::Value::TaskDetail(box_detail(&runner)))],
                ("task.get", _) => {
                    let mut detail = task_detail();
                    if typed_log.with_file_name("rows").exists() {
                        let task = detail.task.as_mut().expect("a task");
                        task.worktree_id = Some(id_bytes(TREE));
                        task.status = farcooler_protocol::v1::TaskStatus::InReview as i32;
                    }
                    vec![support::answer(&req, result::Value::TaskDetail(detail))]
                }
                ("task.note", Some(request::Payload::TaskNoteAppend(n))) => {
                    let mut log = std::fs::OpenOptions::new().create(true).append(true).open(typed_log.with_file_name("notes")).unwrap();
                    writeln!(log, "{} {}", n.kind, n.body).unwrap();
                    vec![support::answer(&req, result::Value::TaskNote(Default::default()))]
                }
                ("agent.rows", _) => vec![support::answer(&req, result::Value::AgentRowPage(chat_page(typed_log.with_file_name("uploads").exists())))],
                ("agent.file", Some(request::Payload::AgentFile(asked))) => {
                    let bytes = if asked.index == 0 { PIXEL } else { b"wrote invoice.png\n" };
                    vec![support::answer(&req, result::Value::AgentFile(support::file_piece(bytes, asked.offset)))]
                }
                ("terminal.paste_file", Some(request::Payload::TerminalFilePut(put))) => {
                    let stored = put.offset + put.chunk.len() as u64;
                    let whole = stored == put.total_size;
                    if whole {
                        staged.insert(put.transfer_id, (put.mime, stored));
                    }
                    let path = whole.then(|| "/fake/staged".to_string());
                    vec![support::answer(&req, result::Value::TerminalFilePut(farcooler_protocol::v1::TerminalFilePutResult { stored, path }))]
                }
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
                            Some(Content::StagedImage(id)) => {
                                let (mime, size) = &staged[&id];
                                writeln!(images, "{mime} {size}").unwrap();
                            }
                            Some(Content::StagedFile(file)) => {
                                let mut files = std::fs::OpenOptions::new().create(true).append(true).open(typed_log.with_file_name("files")).unwrap();
                                writeln!(files, "{} {}", file.name, staged[&file.transfer_id].1).unwrap();
                            }
                            _ => {}
                        }
                    }
                    let mut log = std::fs::OpenOptions::new().create(true).append(true).open(typed_log.with_file_name("composed")).unwrap();
                    writeln!(log, "{text}").unwrap();
                    vec![support::answer(&req, result::Value::TerminalTold(farcooler_protocol::v1::TerminalTold { queued: false }))]
                }
                ("needs_you.list", _) => vec![support::answer(&req, result::Value::NeedsYouList(waiting(&typed_log, &runner)))],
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
                (other, _) => panic!("the fake daemon doesn't know {other}"),
            },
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
