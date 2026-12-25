use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use super::{PER_PERSON, PLACES, Turns, blocking, on_a_thread, request};

/// The defect: a task that blocks holds up others though most workers are idle, because the one it had woken waits
/// in its worker's own slot. The fix: on a thread of its own it holds up none.
#[test]
fn a_blocking_task_holds_up_its_neighbours_only_on_a_worker() {
    // How late a task woken by a blocking one runs, of four workers.
    let late = |off: bool| {
        let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(4).enable_all().build().unwrap();
        let took = runtime.block_on(async move {
            let (wake, woken) = tokio::sync::oneshot::channel::<Instant>();
            let waiting = tokio::spawn(async move { woken.await.unwrap().elapsed() });
            tokio::time::sleep(Duration::from_millis(50)).await;
            let blocking = async move {
                wake.send(Instant::now()).unwrap();
                std::thread::sleep(Duration::from_millis(1500));
            };
            let blocked = if off { tokio::spawn(on_a_thread(blocking)) } else { tokio::spawn(blocking) };
            let took = waiting.await.unwrap();
            blocked.await.unwrap();
            took
        });
        runtime.shutdown_background();
        took
    };
    assert!(late(false) > Duration::from_millis(1000), "the woken task waits for the one that woke it");
    assert!(late(true) < Duration::from_millis(1000));
}

#[tokio::test]
async fn dropping_the_answer_drops_the_work() {
    struct Dropped(Arc<AtomicBool>);
    impl Drop for Dropped {
        fn drop(&mut self) { self.0.store(true, Ordering::SeqCst); }
    }
    let gone = Arc::new(AtomicBool::new(false));
    let (started, start) = tokio::sync::oneshot::channel();
    let held = Dropped(gone.clone());
    let asking = tokio::spawn(on_a_thread(async move {
        let _held = held;
        started.send(()).unwrap();
        std::future::pending::<()>().await
    }));
    start.await.unwrap();
    asking.abort();
    let until = Instant::now() + Duration::from_secs(10);
    while !gone.load(Ordering::SeqCst) {
        assert!(Instant::now() < until, "the work went on for nobody");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

#[tokio::test]
async fn an_answer_and_a_panic_both_come_back() {
    assert_eq!(on_a_thread(async { tokio::time::sleep(Duration::from_millis(1)).await; 7 }).await, 7);
    let raised = tokio::spawn(on_a_thread(async { panic!("said") })).await.unwrap_err();
    assert!(raised.is_panic());
}

/// More requests than there are places, every one waiting: another caller, and another of the same person's, is served.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_waiting_request_holds_no_place() {
    let turns = Arc::new(Turns::default());
    let started = Arc::new(AtomicUsize::new(0));
    let mut held = tokio::task::JoinSet::new();
    for _ in 0..PLACES + 100 {
        let (turns, started) = (turns.clone(), started.clone());
        held.spawn(async move {
            request(&turns, "agent.rows_follow", None, || "waits".into(), async move {
                started.fetch_add(1, Ordering::SeqCst);
                std::future::pending::<()>().await
            }).await
        });
    }
    until(|| started.load(Ordering::SeqCst) == PLACES + 100).await;
    assert_eq!(request(&turns, "task.list", None, || "waits".into(), async { 7 }).await, 7);
}

/// One person's calls all blocked, on several connections: they have `PER_PERSON` threads, everyone else the rest, and
/// the calls that never queue are answered to that person too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_person_never_takes_every_place() {
    let (stuck, running) = (Arc::new(AtomicBool::new(true)), Arc::new(AtomicUsize::new(0)));
    let _let_go = LetGo(stuck.clone());
    let connections: Vec<_> = (0..3).map(|_| Arc::new(Turns::default())).collect();
    let mut held = tokio::task::JoinSet::new();
    for n in 0..PER_PERSON * 2 {
        let (turns, stuck, running) = (connections[n % 3].clone(), stuck.clone(), running.clone());
        held.spawn(async move {
            request(&turns, "task.create", Some("phone"), || "@bob".into(), async move {
                running.fetch_add(1, Ordering::SeqCst);
                while stuck.load(Ordering::SeqCst) { std::thread::sleep(Duration::from_millis(5)); }
            }).await
        });
    }
    until(|| running.load(Ordering::SeqCst) == PER_PERSON).await;
    let asked = Instant::now();
    assert_eq!(request(&Turns::default(), "task.list", None, || "owner".into(), async { 7 }).await, 7);
    for method in ["daemon.version", "client.revoke"] {
        assert_eq!(request(&connections[0], method, Some("phone"), || "@bob".into(), async { 8 }).await, 8);
    }
    assert!(asked.elapsed() < Duration::from_secs(1), "{:?}", asked.elapsed());
    assert_eq!(running.load(Ordering::SeqCst), PER_PERSON);
    // A caller that goes while its step is blocked leaves the place taken: the thread still is.
    held.abort_all();
    tokio::time::sleep(Duration::from_millis(50)).await;
    let queued = tokio::spawn(async move { request(&connections[1], "task.list", Some("phone"), || "@bob".into(), async { 9 }).await });
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!queued.is_finished());
    stuck.store(false, Ordering::SeqCst);
    assert_eq!(queued.await.unwrap(), 9);
}

#[tokio::test]
async fn a_request_is_woken_for_each_wait_and_its_panic_and_its_end_come_back() {
    let turns = Turns::default();
    let steps = request(&turns, "task.list", None, String::new, async {
        for _ in 0..3 { tokio::time::sleep(Duration::from_millis(1)).await; }
        // Where the step runs, so it needs no thread besides.
        let here = std::thread::current().id();
        assert_eq!(blocking(move || std::thread::current().id() == here).await, Some(true));
        assert_eq!(blocking(|| -> u8 { panic!("said") }).await, None);
        // A wake during the step isn't lost.
        tokio::task::yield_now().await;
        7
    }).await;
    assert_eq!(steps, 7);
    let raised = tokio::spawn(async { request(&Turns::default(), "task.list", None, String::new, async { panic!("said") }).await }).await;
    assert!(raised.unwrap_err().is_panic());

    let gone = Arc::new(AtomicBool::new(true));
    let held = LetGo(gone.clone());
    let (started, start) = tokio::sync::oneshot::channel();
    let asking = tokio::spawn(async move {
        request(&Turns::default(), "workflow.get", None, String::new, async move {
            let _held = held;
            started.send(()).unwrap();
            std::future::pending::<()>().await
        }).await
    });
    start.await.unwrap();
    asking.abort();
    until(|| !gone.load(Ordering::SeqCst)).await;
}

struct LetGo(Arc<AtomicBool>);
impl Drop for LetGo { fn drop(&mut self) { self.0.store(false, Ordering::SeqCst); } }

async fn until(done: impl Fn() -> bool) {
    let limit = Instant::now() + Duration::from_secs(10);
    while !done() {
        assert!(Instant::now() < limit, "it never came");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}
