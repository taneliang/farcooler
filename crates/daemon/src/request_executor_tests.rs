use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use super::on_a_thread;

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
