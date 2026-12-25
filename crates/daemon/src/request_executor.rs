//! Where requests are served, apart from everything that can block (ov-2162).
//!
//! Every task of the daemon shared one tokio runtime: the connections, their
//! requests, the engine, the watches. Store writes, `/proc` walks and file
//! reads are blocking calls, and one of them holds the worker it runs on. It
//! needn't fill all twelve to stop the rest: a worker that takes a blocking
//! task may be the one that polled for timers and sockets, and the task it had
//! just woken waits in its own slot, which no other worker takes from. That is
//! how the log had executor stalls of 11 to 29 s on Dec 24 with no request in
//! flight at all.
//!
//! So connections have an executor of their own, on which nothing blocks. The
//! daemon's own loops each run on a thread of their own (`on_a_thread`), and a
//! request runs in steps (`request`): on a thread from each time it is woken
//! until it next waits, and on none while it waits. So a slow call holds up
//! only what made it, and a request that is only waiting, as a follow does for
//! up to 25 s, holds nothing.
//!
//! Threads are shared out by who asks. Each step takes one of `PLACES`, and
//! no person has more than `PER_PERSON` of them. The few calls in
//! `never_queues` have places, and threads for what they hand on, that nothing
//! else takes: whether a link is alive, and cutting off a device.

use std::cell::Cell;
use std::collections::HashMap;
use std::future::Future;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::pin::Pin;
use std::sync::{Arc, LazyLock, Mutex, OnceLock, PoisonError, Weak};
use std::task::{Context, Poll, Wake, Waker};
use std::time::Duration;

use tokio::runtime::{Handle, Runtime};
use tokio::sync::{Notify, Semaphore, oneshot};

/// Threads for connections, which only read frames, wait and write them.
const WORKERS: usize = 2;

/// The most steps of requests on threads at once. With the two below it, inside
/// the 512 blocking threads of the connections' runtime, which run them.
const PLACES: usize = 384;
/// The most of `PLACES` one person's requests take, over all their devices and
/// connections. The owner is one person, and so are their agents.
const PER_PERSON: usize = 128;
/// Steps of the calls that never queue behind the rest, and how many of them
/// one device, or one local connection, takes.
const URGENT: usize = 32;
const PER_CALLER_URGENT: usize = 4;
/// Connections being asked whose they are, each once.
const ASKING: usize = 32;
const _: () = assert!(PLACES + URGENT + ASKING < 512);

static ORDINARY_PLACES: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(PLACES)));
static URGENT_PLACES: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(URGENT)));
static ASKING_PLACES: Semaphore = Semaphore::const_new(ASKING);
/// Each person's and device's share, for as long as a connection of theirs holds it.
static SHARES: LazyLock<Mutex<HashMap<String, Weak<Semaphore>>>> = LazyLock::new(Mutex::default);

struct Executors {
    /// Connections, and the clocks a request's deadline is kept by.
    connections: Runtime,
    /// Everything else: the runtime the daemon was started on.
    work: Handle,
}

static EXECUTORS: OnceLock<Executors> = OnceLock::new();

/// Start the connections' executor beside the runtime this is called on. Once
/// per process: a second call answers the first's.
pub fn start() -> std::io::Result<&'static Handle> {
    if EXECUTORS.get().is_none() {
        let connections = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(WORKERS)
            .thread_name("connections")
            .enable_all()
            .build()?;
        if let Err(second) = EXECUTORS.set(Executors { connections, work: Handle::current() }) {
            second.connections.shutdown_background();
        }
    }
    Ok(EXECUTORS.get().expect("set above").connections.handle())
}

/// Run `work` on a thread where it may block, and answer what it came to.
///
/// Dropping the answer's future drops `work` at its next wait, as dropping
/// `work` itself would have. A panic in it is raised here.
pub async fn on_a_thread<F>(work: F) -> F::Output
where
    F: Future + Send + 'static,
    F::Output: Send + 'static,
{
    let runtime = EXECUTORS.get().map_or_else(Handle::current, |e| e.work.clone());
    let (_asking, gone) = oneshot::channel::<()>();
    let inner = runtime.clone();
    let ran = runtime.spawn_blocking(move || {
        inner.block_on(async move {
            tokio::select! {
                biased;
                _ = gone => None,
                out = work => Some(out),
            }
        })
    });
    match ran.await {
        Ok(Some(out)) => out,
        Err(e) if e.is_panic() => std::panic::resume_unwind(e.into_panic()),
        // The runtime is stopping, and this with it.
        Ok(None) | Err(_) => std::future::pending().await,
    }
}

/// Whether `method` must be answered however much else is asked: a client ends
/// a link whose `daemon.version` is silent, and a device is cut off by
/// `client.revoke`, which may need a challenge first.
///
/// What they start runs on the connections' runtime, so only short calls that
/// start no task of their own belong here.
fn never_queues(method: &str) -> bool {
    matches!(method, "daemon.version" | "auth.challenge" | "client.revoke" | "client.revoke_session")
}

/// The places one connection's requests are counted in.
#[derive(Default)]
pub(crate) struct Turns {
    person: tokio::sync::OnceCell<Arc<Semaphore>>,
    urgent: OnceLock<Arc<Semaphore>>,
}

/// Where a request's steps run, and what each of them takes first.
struct Turn {
    own: Arc<Semaphore>,
    all: Arc<Semaphore>,
    /// The runtime the steps run on.
    threads: Handle,
    /// The runtime what they start runs on.
    context: Handle,
}

impl Turns {
    /// `device` is the enrolled device, if one is named. `person` finds whose the connection is, and may block.
    async fn turn(&self, method: &str, device: Option<&str>, person: impl FnOnce() -> String + Send + 'static) -> Turn {
        let (threads, work) = match EXECUTORS.get() {
            Some(e) => (e.connections.handle().clone(), e.work.clone()),
            None => (Handle::current(), Handle::current()),
        };
        if never_queues(method) {
            let own = self.urgent.get_or_init(|| match device {
                Some(device) => share(format!("device {device}"), PER_CALLER_URGENT),
                None => Arc::new(Semaphore::new(PER_CALLER_URGENT)),
            });
            return Turn { own: own.clone(), all: URGENT_PLACES.clone(), context: threads.clone(), threads };
        }
        let own = self.person.get_or_init(|| async {
            let _asking = ASKING_PLACES.acquire().await.expect("never closed");
            let context = work.clone();
            let asked = threads.spawn_blocking(move || { let _in = context.enter(); person() }).await;
            share(format!("person {}", asked.unwrap_or_else(|_| "?".into())), PER_PERSON)
        }).await;
        Turn { own: own.clone(), all: ORDINARY_PLACES.clone(), threads, context: work }
    }
}

fn share(who: String, places: usize) -> Arc<Semaphore> {
    let mut shares = SHARES.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(held) = shares.get(&who).and_then(Weak::upgrade) { return held; }
    shares.retain(|_, held| held.strong_count() > 0);
    let new = Arc::new(Semaphore::new(places));
    shares.insert(who, Arc::downgrade(&new));
    new
}

/// Run `work`, a request, in steps. Dropping the answer's future drops `work`
/// at its next wait, and a panic in it is raised here, as `on_a_thread`'s are.
pub(crate) async fn request<F>(
    turns: &Turns, method: &str, device: Option<&str>, person: impl FnOnce() -> String + Send + 'static, work: F,
) -> F::Output
where
    F: Future + Send + 'static,
    F::Output: Send + 'static,
{
    let turn = turns.turn(method, device, person).await;
    let woken = Arc::new(Woken(Notify::new()));
    let mut held = Held { work: Some(Box::pin(work)), threads: turn.threads.clone(), context: turn.context.clone() };
    loop {
        // One's own share first, so whoever has used theirs up waits holding no place.
        let own = turn.own.clone().acquire_owned().await.expect("never closed");
        let place = turn.all.clone().acquire_owned().await.expect("never closed");
        let waker = Waker::from(woken.clone());
        let step = turn.threads.spawn_blocking(move || {
            // Kept until the step is over, whether or not anybody still waits for it.
            let _places = (own, place);
            let polled = held.step(&waker);
            (polled, held)
        });
        held = match step.await {
            Ok((Poll::Ready(out), _)) => return out,
            Ok((Poll::Pending, held)) => held,
            Err(e) if e.is_panic() => std::panic::resume_unwind(e.into_panic()),
            // The runtime is stopping, and this with it.
            Err(_) => std::future::pending().await,
        };
        woken.0.notified().await;
    }
}

/// Wakes a request for its next step. A wake during a step is kept for after it.
struct Woken(Notify);
impl Wake for Woken {
    fn wake(self: Arc<Self>) { self.0.notify_one(); }
}

/// A request between its steps. Dropping it may block too, so that is done on a thread.
struct Held<F: Future + Send + 'static> {
    work: Option<Pin<Box<F>>>,
    threads: Handle,
    context: Handle,
}
impl<F: Future + Send + 'static> Held<F> {
    fn step(&mut self, waker: &Waker) -> Poll<F::Output> {
        let _in = self.context.enter();
        let _on = OnAStep::begin();
        let polled = self.work.as_mut().expect("polled only until it is done").as_mut().poll(&mut Context::from_waker(waker));
        if polled.is_ready() { self.work = None; }
        polled
    }
}
impl<F: Future + Send + 'static> Drop for Held<F> {
    fn drop(&mut self) {
        let Some(work) = self.work.take() else { return };
        let context = self.context.clone();
        drop(self.threads.spawn_blocking(move || { let _in = context.enter(); drop(work); }));
    }
}

thread_local! {
    static ON_A_STEP: Cell<bool> = const { Cell::new(false) };
}
struct OnAStep;
impl OnAStep {
    fn begin() -> Self { ON_A_STEP.set(true); Self }
}
impl Drop for OnAStep {
    fn drop(&mut self) { ON_A_STEP.set(false); }
}

/// What `work` came to, or `None` if it panicked. In a request it runs right
/// here, in the place the request's step has, and elsewhere on a thread of its
/// own. For a call many of which may be held at once: `spawn_blocking` in each
/// would take threads nobody counts.
pub(crate) async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    if ON_A_STEP.get() { return catch_unwind(AssertUnwindSafe(work)).ok(); }
    tokio::task::spawn_blocking(work).await.ok()
}

/// `work`, or `None` once `limit` has passed, by a clock nothing blocks.
pub(crate) async fn timeout<F: Future>(limit: Duration, work: F) -> Option<F::Output> {
    let deadline = {
        let _on = EXECUTORS.get().map(|e| e.connections.enter());
        tokio::time::timeout(limit, work)
    };
    deadline.await.ok()
}

#[cfg(test)]
#[path = "request_executor_tests.rs"]
mod tests;
