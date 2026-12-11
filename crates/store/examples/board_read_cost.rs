//! What reading the largest board's tickets costs a runner's database (ov-1770), as `task.list` reads them
//! (`list_tasks` for one workspace), for profiling a copy of a real database. Never point it at a live runner's.
//!
//!   board_read_cost <copy of farcooler.db> <rounds>
fn main() {
    let path = std::env::args().nth(1).expect("the database copy");
    let rounds: usize = std::env::args().nth(2).map_or(20, |n| n.parse().expect("rounds"));
    let store = farcooler_store::Store::open(&path).expect("open the copy");
    let (workspace, count) = store.list_workspaces(None).expect("workspaces").into_iter()
        .map(|w| (w.id, store.list_tasks(farcooler_store::TaskScope::Workspace(w.id), None).map_or(0, |t| t.len())))
        .max_by_key(|(_, n)| *n).expect("a workspace");
    let at = std::time::Instant::now();
    for _ in 0..rounds {
        store.list_tasks(farcooler_store::TaskScope::Workspace(workspace), None).expect("list");
    }
    println!("{count} tickets: {:.1} ms a read over {rounds}", at.elapsed().as_secs_f64() * 1000.0 / rounds as f64);
}
