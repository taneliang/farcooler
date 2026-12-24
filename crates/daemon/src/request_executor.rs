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
//! So connections have an executor of their own, on which nothing blocks. What
//! a request does runs on a thread of its own (`on_a_thread`), and so do the
//! daemon's own loops, so a slow call holds up only what made it.

use std::future::Future;
use std::sync::OnceLock;
use std::time::Duration;

use tokio::runtime::{Handle, Runtime};
use tokio::sync::{Semaphore, oneshot};

/// Threads for connections, which only read frames, wait and write them.
const WORKERS: usize = 2;

/// The most requests on threads at once: half of tokio's blocking threads
/// (512), so what a request itself hands to one always finds a place.
static PLACES: Semaphore = Semaphore::const_new(256);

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
pub fn on_a_thread<F>(work: F) -> impl Future<Output = F::Output> + Send
where
    F: Future + Send + 'static,
    F::Output: Send + 'static,
{
    async move {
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
}

/// `on_a_thread`, for a request: it waits for a place when `PLACES` are taken.
pub(crate) async fn request<F>(work: F) -> F::Output
where
    F: Future + Send + 'static,
    F::Output: Send + 'static,
{
    let _place = PLACES.acquire().await.expect("never closed");
    on_a_thread(work).await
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
