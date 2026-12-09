//! What today's web client pulls over the wire per refresh, measured against a
//! real runner (ov-1754). It reads through a byte-counting proxy in front of the
//! daemon's socket, so the numbers are the framed protobuf a browser's SSH
//! channel carries (before SSH's own few percent), not a re-encoding.
//!
//!   glacier_wire_probe <farcoolerd.sock> <task-prefix | workspace-id-prefix> [--write-board FILE] [--write-rows FILE]
//!
//! Read-only: every call here is a list, a get or a page. `--write-board`
//! saves the board's `task.list` JSON (the shape `farcooler task list --json`
//! prints) and `--write-rows` every page of the orchestrator's rows, for the
//! browser checks' fixtures.

use farcooler_client::session::Session;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use uuid::Uuid;

#[derive(Default)]
struct Meter {
    up: AtomicU64,
    down: AtomicU64,
}

async fn pump(mut from: impl AsyncReadExt + Unpin, mut to: impl AsyncWriteExt + Unpin, count: Arc<Meter>, down: bool) {
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = match from.read(&mut buf).await {
            Ok(0) | Err(_) => return,
            Ok(n) => n,
        };
        let counter = if down { &count.down } else { &count.up };
        counter.fetch_add(n as u64, Ordering::Relaxed);
        if to.write_all(&buf[..n]).await.is_err() {
            return;
        }
    }
}

struct Probe {
    meter: Arc<Meter>,
    lines: Vec<serde_json::Value>,
}

impl Probe {
    fn start(&self) -> (u64, u64, Instant) {
        (self.meter.up.load(Ordering::Relaxed), self.meter.down.load(Ordering::Relaxed), Instant::now())
    }
    fn record(&mut self, what: &str, (up, down, at): (u64, u64, Instant), extra: serde_json::Value) {
        let line = serde_json::json!({
            "call": what,
            "up_bytes": self.meter.up.load(Ordering::Relaxed) - up,
            "down_bytes": self.meter.down.load(Ordering::Relaxed) - down,
            "ms": at.elapsed().as_secs_f64() * 1000.0,
            "extra": extra,
        });
        println!("{line}");
        self.lines.push(line);
    }
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (socket, prefix) = (args[1].clone(), args[2].clone());
    let flag = |name: &str| args.iter().position(|a| a == name).map(|i| args[i + 1].clone());
    let dir = tempfile::tempdir().expect("a temp dir");
    let proxy = dir.path().join("p.sock");
    let listener = tokio::net::UnixListener::bind(&proxy).expect("bind the proxy");
    let meter = Arc::new(Meter::default());
    let m = meter.clone();
    tokio::spawn(async move {
        while let Ok((client, _)) = listener.accept().await {
            let daemon = tokio::net::UnixStream::connect(&socket).await.expect("reach the daemon");
            let (cr, cw) = client.into_split();
            let (dr, dw) = daemon.into_split();
            tokio::spawn(pump(cr, dw, m.clone(), false));
            tokio::spawn(pump(dr, cw, m.clone(), true));
        }
    });

    let mut probe = Probe { meter, lines: Vec::new() };
    let at = probe.start();
    let session = Session::connect_local(&proxy).await.expect("handshake");
    probe.record("handshake", at, serde_json::json!({}));

    let at = probe.start();
    let spaces = session.workspaces().await.expect("workspace.list");
    probe.record("workspace.list", at, serde_json::json!({ "workspaces": spaces.len() }));
    let space = spaces.iter()
        .find(|w| w.task_prefix == prefix
            || Uuid::from_slice(&w.id).is_ok_and(|id| id.simple().to_string().starts_with(&prefix)))
        .expect("a workspace with that task prefix or id prefix");
    let ws = Uuid::from_slice(&space.id).unwrap();
    let repo = Uuid::from_slice(&space.repository_id).unwrap();

    let at = probe.start();
    let board = session.tasks(repo, Some(ws)).await.expect("task.list");
    let tasks = board["tasks"].as_array().map(Vec::len).unwrap_or(0);
    let json_bytes = board.to_string().len();
    probe.record("task.list (Board poll, every 5 s)", at, serde_json::json!({ "tasks": tasks, "as_json_bytes": json_bytes }));
    if let Some(path) = flag("--write-board") {
        std::fs::write(path, board.to_string()).expect("write the board");
    }

    let at = probe.start();
    let projected = session.web_board(ws, repo).await.expect("web board");
    probe.record("web board (task.list + projection)", at,
        serde_json::json!({ "projected_json_bytes": projected.to_string().len() }));

    let at = probe.start();
    let needs = session.needs_you().await.expect("needs_you.list");
    probe.record("needs_you.list (every 5 s on every page)", at,
        serde_json::json!({ "items": needs["items"].as_array().map(Vec::len) }));

    let at = probe.start();
    let _ = session.host().await.expect("host.health");
    probe.record("host.health (every 5 s on every page)", at, serde_json::json!({}));

    let at = probe.start();
    let inventory = session.work_inventory().await.expect("work inventory");
    probe.record("work inventory (every 5 s on every page)", at,
        serde_json::json!({ "json_bytes": serde_json::to_string(&inventory).unwrap().len() }));

    let at = probe.start();
    let plan = session.plan(ws).await;
    probe.record("plan.get (Plan poll, every 1.5 s)", at, serde_json::json!({ "ok": plan.is_ok() }));

    // ov-1764: Plan now reads once, then asks `since` the revision it holds,
    // on the runner's `plan_changed` and every `PLAN_FALLBACK_MS` otherwise.
    // An idle board answers about 20 bytes, so a minute of an open Plan is
    // (60 000 / PLAN_FALLBACK_MS) of these: it must stay under 2 KB.
    if let Ok(plan) = &plan
        && let Some(held) = plan.revision
    {
        const PLAN_FALLBACK_MS: u64 = 15_000;
        let asks = 60_000 / PLAN_FALLBACK_MS;
        let at = probe.start();
        for _ in 0..asks {
            let answer = session.plan_since(ws, held).await.expect("plan.get since");
            assert!(answer.since.is_some_and(|s| !s.reread), "the board moved while it was measured");
        }
        let (up, down) = (probe.meter.up.load(Ordering::Relaxed) - at.0, probe.meter.down.load(Ordering::Relaxed) - at.1);
        probe.record("plan.get since (Plan open, a minute idle)", at,
            serde_json::json!({ "asks": asks, "bytes_a_minute": up + down, "budget": 2048, "within": up + down < 2048 }));
    }

    if let Some(first) = board["tasks"].as_array().and_then(|t| t.iter().find(|t| t["status"] == "in_progress")) {
        let id = Uuid::parse_str(first["id"].as_str().unwrap()).unwrap();
        let at = probe.start();
        let _ = session.web_ticket(ws, id).await;
        probe.record("ticket (task.get + terminal.list + worktree.list, every 5 s)", at,
            serde_json::json!({ "key": first["key"] }));
    }

    let Some(seat) = space.orchestrator_terminal_id.as_ref().and_then(|b| Uuid::from_slice(b).ok()) else {
        println!("no orchestrator here");
        return;
    };
    let at = probe.start();
    let page = session.agent_rows(seat, None, 100, None).await.expect("agent.rows");
    let (epoch, rev) = (page.epoch, page.rev);
    probe.record("agent.rows newest 100 (chat open)", at, serde_json::json!({ "rows": page.rows.len() }));
    let mut pages = vec![page.clone()];
    let mut more = page.more_before;
    let mut before = page.rows.first().map(|r| r.ord);
    let (mut rows, mut bytes) = (page.rows.len(), 0u64);
    let all = probe.start();
    while more {
        let next = session.agent_rows(seat, before, 500, None).await.expect("agent.rows page");
        rows += next.rows.len();
        bytes += next.rows.iter().map(|r| r.row_json.len() as u64).sum::<u64>();
        more = next.more_before && !next.rows.is_empty();
        before = next.rows.first().map(|r| r.ord);
        pages.push(next);
    }
    probe.record("agent.rows, the whole transcript by pages of 500", all,
        serde_json::json!({ "rows": rows, "row_json_bytes": bytes, "pages": pages.len() }));
    if let Some(path) = flag("--write-rows") {
        let mut every: Vec<_> = pages.iter().flat_map(|p| p.rows.iter())
            .map(|r| serde_json::json!({ "id": r.id, "ord": r.ord, "rev": r.rev, "row": r.row_json })).collect();
        every.sort_by_key(|r| r["ord"].as_u64());
        std::fs::write(path, serde_json::Value::Array(every).to_string()).expect("write the rows");
    }

    let at = probe.start();
    let _ = session.agent_rows_follow(seat, epoch, rev, 0, None).await;
    probe.record("agent.rows_follow, nothing new (wait 0)", at, serde_json::json!({}));

    if let Some(path) = flag("--out") {
        std::fs::write(path, serde_json::Value::Array(probe.lines).to_string()).expect("write the report");
    }
}
