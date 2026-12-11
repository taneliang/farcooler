//! What an open Board asks of a runner while nothing changes (ov-1770), for measuring the daemon's idle CPU with
//! the web app open. Every 5 s, as `app.ts`'s `NEEDS_POLL_MS` timer does while the page is visible, it reads the
//! runner's health, Needs you, the work inventory, and the Board's `task.list` (as `web_board` reads it).
//!
//!   board_idle_probe <farcoolerd.sock> <task-prefix | workspace-id-prefix> <seconds> [<period-ms> <call>]
//!
//! With a period and one of `health`, `needs`, `inventory` or `board`, it makes only that call, every period (0: back
//! to back), to cost each call alone. Read-only: every call is a list or a get. It prints one line per round with how
//! long the round took.

use farcooler_client::session::Session;
use std::time::{Duration, Instant};
use uuid::Uuid;

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (socket, prefix) = (std::path::PathBuf::from(&args[1]), args[2].clone());
    let seconds: u64 = args[3].parse().expect("seconds");
    let session = Session::connect_local(&socket).await.expect("handshake");
    let spaces = session.workspaces().await.expect("workspace.list");
    let space = spaces.iter()
        .find(|w| w.task_prefix == prefix
            || Uuid::from_slice(&w.id).is_ok_and(|id| id.simple().to_string().starts_with(&prefix)))
        .expect("a workspace with that task prefix or id prefix");
    let (ws, repo) = (Uuid::from_slice(&space.id).unwrap(), Uuid::from_slice(&space.repository_id).unwrap());
    let end = Instant::now() + Duration::from_secs(seconds);
    let period = args.get(4).map_or(5000, |p| p.parse::<u64>().expect("period in ms"));
    let mut tick = tokio::time::interval(Duration::from_millis(period.max(1)));
    let mut round = 0;
    if let Some(call) = args.get(5) {
        while Instant::now() < end {
            if period > 0 { tick.tick().await; }
            let at = Instant::now();
            let ok = match call.as_str() {
                "health" => session.host().await.is_ok(),
                "needs" => session.needs_you().await.is_ok(),
                "inventory" => session.work_inventory().await.is_ok(),
                "board" => session.web_board(ws, repo).await.is_ok(),
                other => panic!("no call {other}"),
            };
            round += 1;
            println!("round {round}: {:.0} ms ({call} {ok})", at.elapsed().as_secs_f64() * 1000.0);
        }
        return;
    }
    while Instant::now() < end {
        tick.tick().await;
        let at = Instant::now();
        let (health, needs, inventory, board) = tokio::join!(session.host(), session.needs_you(),
            session.work_inventory(), session.web_board(ws, repo));
        round += 1;
        println!("round {round}: {:.0} ms (health {}, needs {}, inventory {}, board {})", at.elapsed().as_secs_f64() * 1000.0,
            health.is_ok(), needs.is_ok(), inventory.is_ok(), board.is_ok());
    }
}
