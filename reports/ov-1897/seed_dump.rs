
/// ov-1897's measurement, not part of the suite: append to crates/daemon/src/rpc_task_summaries_tests.rs and run it
/// with SEED_OUT set (reports/ov-1897/report.md). Seeds the ov-1883 large-board fixture and writes what the palette's
/// first read gets for it, in `Session::web_board_summary`'s shape.
#[tokio::test]
async fn ov1897_dump_a_large_boards_summaries() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
    let cards: usize = std::env::var("SEED_CARDS").ok().and_then(|n| n.parse().ok()).unwrap_or(5000);
    seed_board(&svc.store, workspace, Actor::User, |board| {
        for n in 0..cards {
            let task = board.card(&format!("Runner: task.list sends only what changed since revision {n}"));
            if n % 5 != 0 { board.status(&task, TaskStatus::Done); }
        }
    });
    let from = std::time::Instant::now();
    let (mut summaries, mut after, mut bytes) = (Vec::new(), bytes::Bytes::new(), 0);
    loop {
        let reply = list(&svc, pb::TaskListRequest { page_after: Some(after), ..ask(workspace) }).unwrap();
        bytes += prost::Message::encoded_len(&reply);
        summaries.extend(reply.summaries);
        match reply.next_page_after { Some(next) if !next.is_empty() => after = next, _ => break }
    }
    let took = from.elapsed();
    let rows: Vec<_> = summaries.iter().map(|s| serde_json::json!({
        "id": uuid::Uuid::from_slice(&s.id).unwrap().to_string(), "key": s.key, "title": s.title,
        "status": if s.status == pb::TaskStatus::Done as i32 { "done" } else { "backlog" },
        "since": s.status_since, "rank": s.rank, "agent": s.agent,
    })).collect();
    println!("{} summaries in {took:?}, {bytes} bytes on the wire", rows.len());
    std::fs::write(std::env::var("SEED_OUT").unwrap(), serde_json::to_vec(&rows).unwrap()).unwrap();
}
