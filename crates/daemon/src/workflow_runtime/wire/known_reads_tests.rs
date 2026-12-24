use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use super::{Answer, GRACE, KnownReads, Result, StillWanted};

/// A read as slow as the test says: each waits for its turn to be let go, then answers its own number.
#[derive(Clone, Default)]
struct Disk { began: Arc<AtomicUsize>, let_go: Arc<(Mutex<usize>, Condvar)>, writes: Arc<AtomicU64> }
impl Disk {
    fn read(&self) -> impl Fn(&StillWanted) -> Result<usize> + Clone + Send + 'static {
        let disk = self.clone();
        move |wanted| {
            let turn = disk.began.fetch_add(1, Ordering::SeqCst) + 1;
            let (let_go, changed) = &*disk.let_go;
            drop(changed.wait_while(let_go.lock().unwrap(), |n| *n < turn).unwrap());
            wanted.check()?;
            Ok(turn)
        }
    }
    fn writes(&self) -> impl Fn() -> u64 + Clone + Send + 'static {
        let writes = self.writes.clone();
        move || writes.load(Ordering::SeqCst)
    }
    fn let_go(&self, reads: usize) { *self.let_go.0.lock().unwrap() = reads; self.let_go.1.notify_all(); }
    fn ask(&self, reads: &KnownReads<&'static str, usize>) -> tokio::task::JoinHandle<Result<Answer<usize>>> {
        let (reads, writes, read) = (reads.clone(), self.writes(), self.read());
        tokio::spawn(async move { reads.get("board", writes, read).await })
    }
    async fn has_begun(&self, reads: usize) {
        let until = Instant::now() + Duration::from_secs(10);
        while self.began.load(Ordering::SeqCst) < reads {
            assert!(Instant::now() < until, "read {reads} never began");
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    }
}
/// Long enough for a caller just spawned to have joined.
async fn joined() { tokio::time::sleep(Duration::from_millis(50)).await; }

#[tokio::test]
async fn identical_reads_in_flight_share_one_answer() {
    let (disk, reads) = (Disk::default(), KnownReads::default());
    let first = disk.ask(&reads);
    disk.has_begun(1).await;
    let more: Vec<_> = (0..5).map(|_| disk.ask(&reads)).collect();
    joined().await;
    disk.let_go(usize::MAX);
    for asked in std::iter::once(first).chain(more) {
        let answer = asked.await.unwrap().unwrap();
        assert_eq!((answer.known.read, answer.age), (1, None));
    }
    assert_eq!(disk.began.load(Ordering::SeqCst), 1);
}

/// However many ask after a write, one read runs and one waits, and none of them is answered from before it.
#[tokio::test]
async fn a_caller_after_a_write_shares_the_next_read_not_the_one_under_way() {
    let (disk, reads) = (Disk::default(), KnownReads::default());
    let before = disk.ask(&reads);
    disk.has_begun(1).await;
    disk.writes.fetch_add(1, Ordering::SeqCst);
    let after: Vec<_> = (0..5).map(|_| disk.ask(&reads)).collect();
    joined().await;
    disk.let_go(usize::MAX);
    assert_eq!(before.await.unwrap().unwrap().known.read, 1);
    for asked in after { assert_eq!(asked.await.unwrap().unwrap().known.read, 2); }
    assert_eq!(disk.began.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn a_slow_read_is_answered_from_the_last_one_with_its_age_and_finishes_beside_it() {
    let (disk, reads) = (Disk::default(), KnownReads::default());
    disk.let_go(1);
    assert_eq!(disk.ask(&reads).await.unwrap().unwrap().known.read, 1);
    joined().await;
    let asked = Instant::now();
    let answer = disk.ask(&reads).await.unwrap().unwrap();
    assert!(asked.elapsed() < GRACE * 4, "{:?}", asked.elapsed());
    assert_eq!(answer.known.read, 1);
    assert!(answer.age.unwrap() >= GRACE, "{:?}", answer.age);
    // Nobody waits for the second read now, and it still replaces the first.
    disk.let_go(2);
    let until = Instant::now() + Duration::from_secs(10);
    while reads.entries()["board"].known.as_ref().unwrap().read != 2 {
        assert!(Instant::now() < until, "the new read never landed");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

#[tokio::test]
async fn a_read_whose_callers_have_all_gone_is_dropped() {
    let (disk, reads) = (Disk::default(), KnownReads::<&'static str, usize>::default());
    let first = disk.ask(&reads);
    disk.has_begun(1).await;
    disk.writes.fetch_add(1, Ordering::SeqCst);
    let queued = disk.ask(&reads);
    joined().await;
    for asked in [first, queued] { asked.abort(); let _ = asked.await; }
    disk.let_go(usize::MAX);
    let until = Instant::now() + Duration::from_secs(10);
    while reads.entries()["board"].running.is_some() {
        assert!(Instant::now() < until, "the read went on for nobody");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(reads.entries()["board"].known.is_none(), "given up, not finished");
    assert_eq!(disk.began.load(Ordering::SeqCst), 1, "the one still waiting never began");
    assert_eq!(disk.ask(&reads).await.unwrap().unwrap().known.read, 2, "and the next caller is served");
}

#[tokio::test]
async fn a_failed_read_says_why_and_the_next_one_is_tried() {
    let reads = KnownReads::<&str, usize>::default();
    let failed = reads.get("board", || 0, |_| Err(super::Error::Refused("the disk said no"))).await;
    assert!(matches!(failed, Err(super::Error::Refused("the disk said no"))));
    let panicked = reads.get("board", || 0, |_| panic!("in a read")).await;
    assert!(matches!(panicked, Err(super::Error::Refused("workflow read worker failed"))));
    assert_eq!(reads.get("board", || 0, |_| Ok(3)).await.unwrap().known.read, 3);
}
